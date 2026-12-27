'use strict';

require('./config/env').loadEnv();
const { integrationStore } = require('./config/integration');
process.env.AI_PROVIDER = integrationStore.get().providers.ai;

const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const logger = require('./utils/logger');
require('./utils/quietSignal').installQuietSignal();
const { getMessageContent, dualUploadParentId, sendReaction } = require('./utils/common');
const { loadBaileys } = require('./utils/baileys');
const { checkRateLimit, shouldNotifyLimit, rateLimitMessage, HEAVY_COMMANDS, STICKER_COMMANDS } = require('./utils/rateLimit');
const { isOwnerMessage, addOwner, OWNERS } = require('./config/owner');
const { isChatAllowed, getSetting } = require('./config/settings');
const { commandRegistry, commandName } = require('./core/commandRegistry');
const { loadPlugins } = require('./core/pluginCatalog');
const { canUseModule } = require('./core/accessControl');
const { notifications } = require('./notifications/service');
const { findLink } = require('./utils/linkMedia');
const { installSoundStickerSupport, rememberSoundSticker } = require('./utils/soundSticker');
const { installSendLimiter, sendQueueDepth } = require('./utils/sendLimiter');
const { installGroupCache, cachedGroupMetadata, cachedGroupList, getCachedGroupMetadata } = require('./utils/groupCache');
const { startTempCleaner } = require('./utils/tempCleaner');
const { installPendingProgress } = require('./utils/pendingProgress');
const { installFluentFfmpegQueue, runWithPriority, ffmpegQueueState } = require('./utils/ffmpegQueue');
const { dialogService, isFailureReply, moduleOffText } = require('./core/dialogService');
const { acquire: acquireInstanceLock } = require('./utils/instanceLock');
const { startControlCenter } = require('./control-center');
const { runWithAiContext } = require('./services/aiProvider');
const { groupDataStore } = require('./services/groupDataStore');
const { downloadService } = require('./services/downloadService');
const { identity } = require('./services/identity');
const { aiQuota } = require('./services/aiQuota');
const { createConnectionMonitor } = require('./core/connectionState');
const { createCrashGuard, EXIT } = require('./utils/crashGuard');
const { STATE_DIR, AUTH_DIR, QR_FILE, LOG_DIR, DATA_DIR, BACKUPS_DIR } = require('./config/paths');
installFluentFfmpegQueue();

let instanceLock;
try {
  instanceLock = acquireInstanceLock(STATE_DIR);
  console.log(`[SHADOW] Instancia única activa. PID ${process.pid}.`);
} catch (error) {
  console.error(`[SHADOW] ${error.message}`);
  process.exit(error.name === 'InstanceLockError' ? 42 : 1);
}

createCrashGuard({
  logger,
  root: __dirname,
  onFatal: () => { try { instanceLock?.release(); } catch {} },
}).install();

const { purgaPlugin, groupPlugin } = loadPlugins(commandRegistry, {
  onError: (name, error) => logger.error(`[plugins] El módulo ${name} no se cargó y queda desactivado: ${error?.stack || error}`),
});
let controlCenter = null;

function elapsedMs(since) {
  return Math.max(0, Date.now() - since);
}

// WhatsApp impone un tamaño práctico por mensaje. Las respuestas largas se
// envían en partes para no truncar el contenido generado por la IA.
function splitWhatsAppText(value, maxChars = 3800) {
  const text = String(value ?? '');
  if (text.length <= maxChars) return [text];
  const parts = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('\n', maxChars);
    if (cut < Math.floor(maxChars * 0.55)) cut = rest.lastIndexOf(' ', maxChars);
    if (cut < Math.floor(maxChars * 0.55)) cut = maxChars;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

const connection = createConnectionMonitor();
let wasConnected = false;
let linked = false;

function isLinked(creds) {
  return !!(creds.registered || creds.account);
}

function confirmWithEnter(rl) {
  return new Promise((resolve) => {
    const done = (ok) => {
      rl.off('line', onLine);
      rl.off('SIGINT', onCancel);
      resolve(ok);
    };
    const onLine = () => done(true);
    const onCancel = () => {
      rl.setPrompt('');
      rl.write(null, { ctrl: true, name: 'u' });
      done(false);
    };
    rl.on('line', onLine);
    rl.on('SIGINT', onCancel);
    rl.setPrompt('Presiona Enter para confirmar o Ctrl + C para escribirlo otra vez. ');
    rl.prompt();
  });
}

function askOwnerNumber() {
  if (!process.stdin.isTTY || OWNERS.length) return Promise.resolve();
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('\nAhora escribe TU número personal, el del dueño del bot. No es para vincular: sirve para que el bot te reconozca y puedas usar los comandos de dueño.');
  console.log('Después de esto aparece el QR o el código para vincular.');
  console.log('Escríbelo todo junto, sin espacios y con el código de país. Ejemplo: 50212345678 o +50212345678.');
  const ask = () => new Promise((resolve) => {
    rl.question('Número del propietario: ', (answer) => {
      const num = String(answer || '').replace(/\D/g, '');
      if (!num) return resolve(ask());
      if (num.length < 8 || num.length > 15) {
        console.log('Número no válido. Escríbelo todo junto con el código de país, por ejemplo 50212345678 o +50212345678.');
        return resolve(ask());
      }
      resolve(confirm(num));
    });
  });
  const confirm = async (num) => {
    console.log(`\n¿Estás seguro de que +${num} es tu número de WhatsApp?`);
    console.log('Si no es tu número, el bot no te va a reconocer como dueño y vas a tener que esperar entre comandos como los demás.');
    console.log('Además, la persona que tenga ese número podrá usar el bot sin límites.');
    if (!(await confirmWithEnter(rl))) return ask();
    try {
      addOwner(num);
      console.log(`Dueño guardado: ${num}`);
    } catch (e) {
      console.log(`No se pudo guardar el dueño: ${e.message}`);
    }
  };
  return ask().finally(() => rl.close());
}

const DEBUG_RECEIVE = process.env.BOT_DEBUG_RECEIVE === '1';
const STARTUP_GRACE_S = 120;
function newCommandSession() {
  return {
    sock: null,
    connected: false,
    waiting: null,
    handledIds: new Set(),
    startedAt: Math.floor(Date.now() / 1000),
  };
}

let activeSession = newCommandSession();

async function withConnectedSocket(session, run) {
  while (session === activeSession && !session.connected) {
    if (!session.waiting) {
      let wake;
      const promise = new Promise(resolve => { wake = resolve; });
      session.waiting = { promise, wake };
    }
    await session.waiting.promise;
  }
  if (session === activeSession) return run(session.sock);
}

function wakeSession(session) {
  session.waiting?.wake();
  session.waiting = null;
}

let connectionInProgress = false;
let closing = false;
let reconnectTimer = null;
let lastDirectorySyncAt = 0;

const sentIds = new Set();
function rememberSent(id) {
  if (!id) return;
  sentIds.add(id);
  if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value);
}

function trackSentMessages(s) {
  const sendMessage = s.sendMessage.bind(s);
  s.sendMessage = async (jid, content, options) => {
    const sent = await sendMessage(jid, content, options);
    rememberSent(sent?.key?.id);
    return sent;
  };
  const relayMessage = s.relayMessage.bind(s);
  s.relayMessage = async (jid, msg, options) => {
    rememberSent(options?.messageId);
    const id = await relayMessage(jid, msg, options);
    rememberSent(id);
    return id;
  };
}

const COOLDOWN_RETRIES = 15;
const WAIT_REASONS = new Set(['cooldown', 'heavyCooldown']);

function limitId(key, senderId) {
  const phone = [key?.participantAlt, key?.remoteJidAlt, key?.senderPn, senderId]
    .find((jid) => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net'));
  return (phone || senderId).replace(/:\d+@/, '@');
}

const MAX_LOGGED_TEXT = 100;

function describeCommand(message, body, isGroup, sourceSock) {
  let where = 'privado';
  if (isGroup) {
    const meta = getCachedGroupMetadata(message.key.remoteJid, sourceSock);
    where = `"${meta?.subject || 'grupo'}"`;
  }
  const actor = String(message?.pushName || message?.notifyName || 'usuario')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'usuario';
  const text = body.replace(/\s+/g, ' ').slice(0, MAX_LOGGED_TEXT);
  return `${actor} en ${where}: ${text}`;
}

async function handleMessage(message, session, source = 'live') {
  if (!message?.message) return;
  const fromMe = !!message.key.fromMe;
  if (fromMe && sentIds.has(message.key.id)) return;
  const chatId = message.key.remoteJid;
  if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@newsletter')) return;

  identity.learnMessage(message);

  // LA PURGA observa toda actividad válida antes de decidir si es un comando.
  try { await purgaPlugin?.observeMessage?.(message, session.sock, source); } catch (e) {
    logger.error(`Error registrando LA PURGA: ${e.message}`);
    notifications.notify('purga', `Un mensaje no quedó contado en LA PURGA: ${e.message}`, { key: `purga-observe:${e?.name || 'Error'}` });
  }
  try {
    if (await groupPlugin?.observeMessage?.(message, session.sock)) return;
  } catch (e) {
    logger.error(`Error en herramientas de grupo: ${e.message}`);
    notifications.notify('errors', `Error en herramientas de grupo: ${e.message}`, { key: `group-observe:${e?.name || 'Error'}` });
  }

  const body = getMessageContent(message);
  const isGroup = chatId.endsWith('@g.us');
  const senderId = (message.key.participant || chatId).replace(/:\d+@/, '@');
  const groupMeta = isGroup ? getCachedGroupMetadata(chatId, session.sock) : null;
  const groupName = groupMeta?.subject || 'grupo';
  const senderName = String(message?.pushName || message?.notifyName || 'usuario')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'usuario';
  const owner = isOwnerMessage(message.key, senderId);
  const cmd = body ? body.split(/\s+/, 1)[0].toLowerCase() : '';
  const normalizedCmd = cmd ? cmd.replace(/^[^\p{L}\p{N}]+/u, '#') : '';
  const policyDecision = cmd && controlCenter?.policyEngine?.evaluateMessage
    ? controlCenter.policyEngine.evaluateMessage({
      chatId,
      isGroup,
      senderId,
      key: message.key,
      owner,
      cmdToken: cmd,
    })
    : null;

  const plugin = policyDecision ? policyDecision.plugin : (cmd ? commandRegistry.resolve(cmd) : null);
  if (isGroup && plugin && !owner) {
    const senderIds = [...new Set([
      senderId,
      message.key.participantAlt,
      message.key.remoteJidAlt,
      message.key.senderPn,
    ].filter(Boolean).map(value => String(value).replace(/:\d+@/g, '@')))];
    const rules = await groupDataStore.activeModerationRules(chatId, senderIds, 'ban');
    const scopes = new Set([
      // #ban ia también vale para #ai; #ban kiss no arrastra al resto del juego social.
      ...[cmd, plugin.command, ...(plugin.aliases || [])]
        .filter(token => commandRegistry.canonical(plugin, token) === commandRegistry.canonical(plugin, cmd)).map(commandName),
      commandRegistry.canonical(plugin, cmd),
      plugin.id && String(plugin.id).toLowerCase(),
      plugin.module && String(plugin.module).toLowerCase(),
    ].filter(Boolean));
    if (rules.some(rule => rule.scope === 'all' || scopes.has(rule.scope))) {
      logger.info(`${describeCommand(message, body, isGroup, session.sock)} — bloqueado por sanción de moderación`);
      await sendReaction(session.sock, message, '🔒');
      return;
    }
  }
  if (isGroup && message.pushName && !fromMe) {
    Promise.resolve(groupDataStore.recordName?.(chatId, senderId, message.pushName)).catch(error => {
      logger.warn(`No se pudo guardar el nombre visible: ${error.message}`);
    });
  }
  if (isGroup && body) {
    Promise.resolve(groupDataStore.recordMessage(chatId, message.key.id, senderId, body, { isCommand: !!plugin })).catch(error => {
      logger.warn(`No se pudo guardar el mensaje del grupo: ${error.message}`);
    });
  }
  controlCenter?.bridge?.observeMessage?.({
    chatId,
    senderId,
    phone: [message.key?.participantAlt, message.key?.remoteJidAlt, message.key?.senderPn]
      .find(v => typeof v === 'string' && v.endsWith('@s.whatsapp.net'))
      ?.split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || null,
    pushName: message.pushName || null,
    isGroup,
    isCommand: !!plugin,
  });
  if (!body || !plugin || !firstTime(message, session.handledIds)) return;

  const commandLog = describeCommand(message, body, isGroup, session.sock);
  if (policyDecision && !policyDecision.allowed) {
    logger.info(`${commandLog} — bloqueado (${policyDecision.reason})`);
    await sendReaction(session.sock, message, '🔒');
    if (!policyDecision.silent && policyDecision.replyText) {
      await session.sock.sendMessage(chatId, {
        text: dialogService.render('permission', policyDecision.replyText),
      }, { quoted: message }).catch(() => {});
    }
    return;
  }
  const linkedAdminControl = plugin.id === 'admin-control'
    && chatId === integrationStore.get().groups.admin;
  if (!policyDecision && !owner && (plugin.ownerOnly || (!linkedAdminControl && !isChatAllowed(isGroup, chatId)))) {
    logger.info(commandLog);
    await sendReaction(session.sock, message, '🔒');
    return;
  }

  const localize = txt => commandRegistry.localize?.(txt, policyDecision?.effectivePrefix) ?? txt;
  const reply = async (txt) => {
    try {
      // Una respuesta de la IA puede empezar por "No hay…" sin que nada haya fallado.
      if (isFailureReply(txt, { titledOnly: plugin.id === 'ai' })) {
        message.__shadowActionFailed = true;
        await sendReaction(session.sock, message, '❌');
      }
      const rendered = dialogService.render(plugin.id === 'purga' ? 'notification' : 'result', localize(txt), {
        personality: plugin.id === 'purga' ? 'purga' : 'shadow',
      });
      const parts = splitWhatsAppText(rendered);
      let sent;
      for (const part of parts) {
        sent = await session.sock.sendMessage(chatId, { text: part }, { quoted: message });
      }
      return sent;
    } catch (err) {
      logger.error(`Error en reply: ${err.message}`);
    }
  };

  if (!policyDecision && plugin.module && !canUseModule({ module: plugin.module, chatId, isGroup, senderId, key: message.key, owner })) {
    logger.info(`${commandLog} — módulo ${plugin.module} deshabilitado o no permitido`);
    await sendReaction(session.sock, message, '🔒');
    return reply(moduleOffText(plugin.module));
  }

  const checkLimit = () => checkRateLimit(limitId(message.key, senderId), {
    chatId,
    isGroup,
    heavy: HEAVY_COMMANDS.has(normalizedCmd) || (STICKER_COMMANDS.has(normalizedCmd) && !!findLink(body)),
    sticker: STICKER_COMMANDS.has(normalizedCmd),
    exempt: owner,
    full: policyDecision ? policyDecision.effectiveRateLimit : getSetting('rateLimit') !== false,
  });
  let limit = checkLimit();
  for (let i = 0; i < COOLDOWN_RETRIES && limit.limited && WAIT_REASONS.has(limit.reason); i++) {
    await new Promise((r) => setTimeout(r, limit.remaining * 1000));
    if (session !== activeSession) return;
    limit = checkLimit();
  }
  if (limit.limited) {
    logger.info(commandLog);
    await sendReaction(session.sock, message, '🕐');
    if (shouldNotifyLimit(limit)) await reply(rateLimitMessage(limit));
    return;
  }

  if (plugin.logsCommand) message.commandLog = commandLog;
  else logger.info(commandLog);

  await sendReaction(session.sock, message, '⏳');

  if (policyDecision?.effectivePrefix) message.effectivePrefix = policyDecision.effectivePrefix;
  const startedAtMs = Date.now();
  const operationId = `command:${chatId}:${message.key.id || startedAtMs}`;
  if (plugin.module !== 'downloads') {
    controlCenter?.bridge?.publishOperation?.({
      operationId,
      kind: 'command',
      status: 'running',
      progress: 5,
      stage: 'Ejecutando comando',
      command: cmd,
      module: plugin.module || plugin.id || 'core',
      groupJid: isGroup ? chatId : null,
    });
  }
  try {
    const run = () => withConnectedSocket(session, sock =>
      runWithAiContext({ provider: policyDecision?.effectiveAiProvider }, () =>
        plugin.handler(message, sock, reply, isGroup, commandRegistry.expandBody(plugin, body), owner),
      ),
    );
    await (owner ? runWithPriority(run) : run());
    if (!message.__shadowActionFailed && !['❌', '🔒', '🕐'].includes(message.__shadowReaction)) {
      await sendReaction(session.sock, message, '✅');
    }
    controlCenter?.bridge?.recordCommandExecution?.({
      command: cmd,
      module: plugin.module || plugin.id || 'core',
      groupJid: isGroup ? chatId : null,
      durationMs: elapsedMs(startedAtMs),
      ok: true,
    });
    if (plugin.module !== 'downloads') {
      controlCenter?.bridge?.publishOperation?.({ operationId, kind: 'command', status: 'ok', progress: 100, stage: 'Completado', command: cmd, module: plugin.module || plugin.id || 'core', durationMs: elapsedMs(startedAtMs) });
    }
    notifications.notify('activity', `${senderName} usó ${cmd} en ${isGroup ? groupName : 'un chat privado'}.`, {
      key: `activity:${chatId}:${plugin.id || plugin.command}`,
    });
    if (plugin.id === 'purga' || plugin.command === '#purga') {
      notifications.notify('purga', 'El propietario usó un comando de LA PURGA.', {
        key: `purga-command:${chatId}:${message.key.id || plugin.command}`,
      });
    }
  } catch (e) {
    controlCenter?.bridge?.recordCommandExecution?.({
      command: cmd,
      module: plugin.module || plugin.id || 'core',
      groupJid: isGroup ? chatId : null,
      durationMs: elapsedMs(startedAtMs),
      ok: false,
      error: e,
    });
    if (plugin.module !== 'downloads') {
      controlCenter?.bridge?.publishOperation?.({ operationId, kind: 'command', status: 'error', progress: 100, stage: 'Error', command: cmd, module: plugin.module || plugin.id || 'core', durationMs: elapsedMs(startedAtMs), errorMessage: e?.message || String(e) });
    }
    logger.error(`Error ejecutando ${cmd}: ${e?.stack || e}`);
    await sendReaction(session.sock, message, '❌');
    notifications.notify('errors', `Falló el comando ${cmd}: ${e?.message || e}`, { key: `command:${plugin.id || plugin.command}:${e?.name || 'Error'}` });
  }
}

function isRecent(message, oldestPendingTimestamp) {
  const ts = message?.messageTimestamp;
  const t = Number(typeof ts?.toNumber === 'function' ? ts.toNumber() : ts);
  return t > 0 && t >= oldestPendingTimestamp;
}

const MAX_HANDLED_IDS = 1000;

function firstTime(message, handledIds) {
  const { remoteJid, fromMe, id } = message.key;
  if (!id) return true;
  const prefix = `${remoteJid},${fromMe ? 1 : 0},`;
  const parent = dualUploadParentId(message);
  const keys = parent ? [prefix + parent, prefix + id] : [prefix + id];
  const seen = keys.some(key => handledIds.has(key));
  for (const key of keys) handledIds.add(key);
  while (handledIds.size > MAX_HANDLED_IDS) handledIds.delete(handledIds.values().next().value);
  return !seen;
}

async function handleCommandBatch(messages, session, since, source = 'live') {
  for (const message of messages || []) {
    if (session !== activeSession) return;
    if (since !== undefined && !isRecent(message, since)) continue;
    try {
      await handleMessage(message, session, source);
    } catch (e) {
      logger.error(`Error procesando mensaje: ${e.message}`);
    }
  }
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer || closing) return;
  logger.info(`Nuevo intento de conexión en ${Math.round(delayMs / 1000)} segundos.`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToWhatsApp();
  }, delayMs);
}

/** Reconexión pedida por una persona: olvida las esperas y las paradas por conflicto o QR vencido. */
function reconnectNow() {
  if (closing) throw new Error('SHADOW se está cerrando.');
  if (activeSession.connected) return { ok: true, message: 'WhatsApp ya está conectado.' };
  if (['logged_out', 'forbidden'].includes(connection.state.phase)) {
    throw new Error('Esta sesión ya no sirve. Vuelve a vincular WhatsApp.');
  }
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  connection.resetForManualRetry();
  connectToWhatsApp();
  return { ok: true, message: 'Reconectando con WhatsApp.' };
}

async function requestPairing(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) throw new Error('Escribe el número con el código de país, solo cifras.');
  if (linked) throw new Error('WhatsApp ya está vinculado.');
  const sock = activeSession.sock;
  if (connection.state.phase !== 'qr' || typeof sock?.requestPairingCode !== 'function') {
    throw new Error('Espera a que aparezca el código QR y vuelve a intentarlo.');
  }
  const code = await sock.requestPairingCode(digits);
  return { ok: true, code: String(code).match(/.{1,4}/g).join('-') };
}

function syncDirectory(sock) {
  // Tras una reconexión corta la lista sigue siendo válida; repetirla provoca rate-overlimit.
  if (lastDirectorySyncAt && Date.now() - lastDirectorySyncAt < 10 * 60_000) return;
  lastDirectorySyncAt = Date.now();
  Promise.resolve(cachedGroupList(sock))
    .then(async groups => {
      for (const group of Object.values(groups || {})) {
        if (group?.id) await groupDataStore.syncGroup(group.id, group);
      }
      await controlCenter?.bridge?.syncDirectoryFromSocket?.();
    })
    .catch(error => {
      lastDirectorySyncAt = 0;
      logger.warn(`No se pudo sincronizar la base de grupos: ${error.message}`);
    });
}

async function connectToWhatsApp() {
  if (connectionInProgress || closing) return;
  connectionInProgress = true;
  connection.connecting();

  try {
    const baileys = await loadBaileys();
    const {
      default: makeWASocket,
      useMultiFileAuthState,
      DisconnectReason,
      fetchLatestBaileysVersion,
      makeCacheableSignalKeyStore,
      Browsers,
      proto,
      WAMessageStubType,
    } = baileys;
    installSoundStickerSupport(proto, logger);

    const baileysLogger = DEBUG_RECEIVE
      ? pino({ level: 'debug' }, pino.destination(path.join(LOG_DIR, 'baileys-debug.log')))
      : pino({ level: 'silent' });
    let { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    linked = isLinked(state.creds);
    // Un arranque sin sesión siempre ofrece QR; el código numérico se pide desde el panel.
    if (!linked) await askOwnerNumber();
    let latest = null;
    if (typeof baileys.fetchLatestWaWebVersion === 'function') {
      try { latest = await baileys.fetchLatestWaWebVersion(); } catch { latest = null; }
    }
    if (!latest?.version || latest.isLatest === false) latest = await fetchLatestBaileysVersion();
    const { version } = latest;

    const currentSock = makeWASocket({
      version,
      browser: Browsers.ubuntu('Chrome'),
      logger: baileysLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      connectTimeoutMs: 60000,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      getMessage: async () => undefined,
      cachedGroupMetadata: jid => cachedGroupMetadata(jid, currentSock),
    });
    const session = activeSession;
    installSendLimiter(currentSock, run => withConnectedSocket(session, run));
    trackSentMessages(currentSock);
    installGroupCache(currentSock, update => {
      if (currentSock !== activeSession.sock) return;
      Promise.resolve(groupPlugin?.handleParticipantUpdate?.(currentSock, update)).catch(error => {
        logger.error(`Error procesando evento de grupo: ${error.message}`);
        notifications.notify('errors', `Evento de grupo: ${error.message}`, { key: `group-event:${error?.name || 'Error'}` });
      });
    });
    installPendingProgress(currentSock);
    session.sock = currentSock;

    if (DEBUG_RECEIVE) {
      currentSock.ws.prependOnceListener('close', code => {
        logger.info(`Cierre WebSocket de WhatsApp. Código: ${code ?? 'desconocido'}.`);
      });
    }

    currentSock.ev.on('creds.update', saveCreds);

    // Nombres y equivalencias teléfono/LID que WhatsApp envía fuera de los mensajes.
    for (const event of ['contacts.upsert', 'contacts.update']) {
      currentSock.ev.on(event, contacts => { for (const contact of contacts || []) identity.learn(contact); });
    }
    currentSock.ev.on('lid-mapping.update', update => {
      for (const item of [].concat(update || [])) identity.learn({ lid: item?.lid, pn: item?.pn });
    });

    currentSock.ev.on('connection.update', ({ connection: status, lastDisconnect, qr }) => {
      if (currentSock !== activeSession.sock) return;
      if (qr) {
        connection.qr(qr);
        controlCenter?.bridge?.publishConnection?.();
        qrcode.generate(qr, { small: true });
        try { fs.writeFileSync(QR_FILE, qr); } catch {}
        console.log('\n[SHADOW] Escanea este QR desde WhatsApp > Dispositivos vinculados.');
        console.log('[SHADOW] El QR tambien quedo guardado en qr.txt.');
        logger.info('QR nuevo listo para escanear (qr.txt).');
      }

      if (status === 'close') {
        Promise.resolve(purgaPlugin?.connectionClosed?.()).catch((e) => logger.error(`Error registrando desconexión de LA PURGA: ${e.message}`));
        notifications.setSocket(null);
        session.connected = false;
        const error = lastDisconnect?.error;
        const code = error?.output?.statusCode ?? error?.data?.reason ?? error?.statusCode;
        linked = isLinked(state.creds);
        const plan = connection.close(code, { linked });
        const detail = `${plan.text} (código ${code ?? 'desconocido'}${error?.message ? `: ${error.message}` : ''})`;
        // Un corte breve es normal en una conexión permanente: solo preocupa si se repite.
        if (plan.retry && plan.kind !== 'conflict' && connection.state.attempts <= 3) logger.info(`Conexión cerrada. ${detail}`);
        else logger.warn(`Conexión cerrada. ${detail}`);
        controlCenter?.bridge?.updateConnection?.({ connected: false, code: code ?? null });
        if (plan.kind !== 'qr' && plan.kind !== 'restart') {
          notifications.notify('connection', `Se perdió la conexión con WhatsApp (código ${code ?? 'desconocido'}).`, { key: `connection-closed:${code ?? 'unknown'}` });
        }
        if (!plan.retry) {
          if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
          if (code === DisconnectReason.loggedOut) {
            activeSession = newCommandSession();
            wakeSession(session);
            logger.error(wasConnected
              ? 'WhatsApp cerró la sesión del bot. Hay que vincularlo otra vez.'
              : 'La vinculación no se completó y WhatsApp cerró la sesión.');
            wasConnected = false;
          }
          logger.error(`Intervención necesaria: ${plan.text} Usa el panel (WhatsApp y conexiones) o la opción "Revincular" del menú. No se borró nada.`);
          return;
        }
        scheduleReconnect(plan.delayMs);
        currentSock.ev.flush();
      }

      if (status === 'open') {
        const reconnecting = wasConnected;
        session.connected = true;
        wakeSession(session);
        wasConnected = true;
        linked = true;
        connection.open();
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        try { fs.unlinkSync(QR_FILE); } catch {}
        logger.info('Bot Conectado');
        controlCenter?.bridge?.updateConnection?.({ connected: true });
        startTempCleaner();
        notifications.setSocket(currentSock);
        if (reconnecting) notifications.notify('connection', 'WhatsApp volvió a conectarse.', { key: 'connection-restored' });
        syncDirectory(currentSock);
        Promise.resolve(purgaPlugin?.connectionOpened?.(currentSock)).catch((e) => logger.error(`Error recuperando LA PURGA: ${e.message}`));
      }
    });

    currentSock.ev.on('messages.upsert', ({ messages = [], type }) => {
      if (currentSock !== activeSession.sock) return;
      if (DEBUG_RECEIVE) {
        for (const m of messages) {
          const text = (getMessageContent(m) || '').slice(0, 30);
          const stub = m.messageStubType ? ` stub ${m.messageStubType} ${m.messageStubParameters?.[0] || ''}` : '';
          logger.info(`Recepción ${type}: ${m.key?.remoteJid}${stub} "${text}"`);
        }
      }
      for (const message of messages) rememberSoundSticker(message);
      if (type === 'notify') return handleCommandBatch(messages, session, undefined, 'notify');
      if (type === 'append') return handleCommandBatch(messages, session, session.startedAt - STARTUP_GRACE_S, 'append');
    });

    currentSock.ev.on('messages.update', updates => {
      if (currentSock !== activeSession.sock) return;
      Promise.resolve(groupPlugin?.handleMessageUpdate?.(currentSock, updates, WAMessageStubType.REVOKE)).catch(error => {
        logger.error(`Error recuperando mensajes eliminados: ${error.message}`);
        notifications.notify('errors', `Error en antidelete: ${error.message}`, { key: `antidelete-update:${error?.name || 'Error'}` });
      });
    });

    currentSock.ev.on('messages.delete', event => {
      if (currentSock !== activeSession.sock) return;
      Promise.resolve(groupPlugin?.handleMessageDelete?.(currentSock, event)).catch(error => {
        logger.error(`Error recuperando mensajes eliminados: ${error.message}`);
        notifications.notify('errors', `Error en antidelete: ${error.message}`, { key: `antidelete-delete:${error?.name || 'Error'}` });
      });
    });

    currentSock.ev.on('messaging-history.set', ({ messages, syncType }) => {
      if (currentSock !== activeSession.sock) return;
      const { INITIAL_BOOTSTRAP, RECENT } = proto.HistorySync.HistorySyncType;
      if (syncType !== INITIAL_BOOTSTRAP && syncType !== RECENT) return;
      // Baileys puede entregar un mensaje nuevo solo en el historial si coincide con un upsert en el búfer.
      const since = Math.max(session.startedAt, Math.floor(Date.now() / 1000) - STARTUP_GRACE_S);
      return handleCommandBatch(messages, session, since, 'history');
    });
  } catch (error) {
    logger.error(`No se pudo iniciar la conexión: ${error?.stack || error}`);
    notifications.notify('errors', `No se pudo iniciar la conexión: ${error?.message || error}`, { key: `connection-start:${error?.name || 'Error'}` });
    scheduleReconnect(connection.failed(error?.message));
  } finally {
    connectionInProgress = false;
  }
}

/** Trabajo pendiente real: envíos a WhatsApp, conversiones de video y descargas. */
const queueDepth = () => sendQueueDepth() + ffmpegQueueState().waiting + downloadService.queue.waiting.length;

function gracefulShutdown(signal, code = EXIT.STOP) {
  if (closing) return;
  closing = true;
  logger.info(`Cierre seguro solicitado: ${signal}.`);
  connection.stopping();
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  // Si algo se queda colgado al cerrar, el proceso termina igualmente.
  setTimeout(() => process.exit(code), 12_000).unref?.();
  try { activeSession.sock?.ev?.removeAllListeners?.(); } catch {}
  try { activeSession.sock?.end?.(undefined); } catch {}
  const step = (label, run) => {
    try { run(); } catch (error) { logger.error(`No se pudo cerrar ${label}: ${error.message}`); }
  };
  step('la base de LA PURGA', () => purgaPlugin?.getService?.()?.stop?.());
  step('la memoria de la IA', () => commandRegistry.findPlugin?.('ai')?.flushMemory?.());
  step('las bases de grupos', () => groupDataStore.close?.());
  step('el uso de IA', () => aiQuota.close());
  step('el directorio de identidades', () => identity.close?.());
  Promise.resolve()
    .then(() => controlCenter?.stop?.())
    .catch(error => logger.error(`No se pudo cerrar el panel: ${error.message}`))
    .finally(() => {
      try { instanceLock?.release(); } catch {}
      // El supervisor entiende 42 como detención y 43 como reinicio inmediato.
      setTimeout(() => process.exit(code), 800);
    });
}

const restartBot = (reason = 'RESTART') => gracefulShutdown(reason, EXIT.RESTART);

/** Aparta la sesión actual en backups/ (nunca la borra) y reinicia para mostrar un QR nuevo. */
function relinkWhatsApp() {
  if (closing) return null;
  let archived = null;
  if (fs.existsSync(AUTH_DIR)) {
    archived = path.join(BACKUPS_DIR, `sesion-whatsapp-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    try { activeSession.sock?.ev?.removeAllListeners?.('creds.update'); } catch {}
    fs.renameSync(AUTH_DIR, archived);
    logger.warn(`Sesión de WhatsApp apartada en backups/${path.basename(archived)}.`);
  }
  try { fs.unlinkSync(QR_FILE); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  restartBot('WHATSAPP_RELINK');
  return archived;
}

// En Windows no se puede pedir a otro proceso que cierre con una señal: se usa este archivo.
const STOP_FILE = path.join(DATA_DIR, '.shadow-stop-requested');
function watchStopRequest() {
  const startedAt = Date.now();
  setInterval(() => {
    fs.stat(STOP_FILE, (error, info) => {
      if (!error && info.mtimeMs >= startedAt - 1000) gracefulShutdown('STOP_FILE');
    });
  }, 1000).unref?.();
}

commandRegistry.findPlugin?.('shadow')?.setRestartHandler?.(() => restartBot('WHATSAPP_OWNER'));
commandRegistry.findPlugin?.('shadow')?.setStatusProvider?.(() => ({ queued: queueDepth(), reconnects: connection.state.reconnects }));
commandRegistry.findPlugin?.('owner')?.setRelinkHandler?.(relinkWhatsApp);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(signal, () => gracefulShutdown(signal)); } catch {}
}

if (process.env.SHADOW_PANEL_ENABLED !== '0') {
  Promise.resolve(startControlCenter({
    store: integrationStore,
    registry: commandRegistry,
    notificationCenter: notifications,
    getSession: () => activeSession,
    getReconnectAttempts: () => connection.state.attempts,
    queueDepth,
    flushRuntime: () => {
      commandRegistry.findPlugin?.('ai')?.flushMemory?.();
      purgaPlugin?.getService?.()?.store?.flush?.();
    },
    controls: {
      getConnection: () => ({ ...connection.snapshot(), linked }),
      restart: () => restartBot('PANEL'),
      stop: () => gracefulShutdown('PANEL'),
      relink: relinkWhatsApp,
      reconnect: reconnectNow,
      requestPairing,
    },
    purgaService: purgaPlugin?.getService?.(),
  })).then(instance => {
    controlCenter = instance;
    if (instance?.listening) {
      logger.info(`[SHADOW CONTROL CENTER] Panel activo en ${instance.listening.protocol || 'http'}://${instance.listening.host}:${instance.listening.port}`);
    }
  }).catch(error => {
    logger.error(`[SHADOW CONTROL CENTER] No se pudo iniciar el servidor web: ${error?.message || error}`);
  });
}

console.log('Si encuentras un error, avísalo en https://github.com/opgbl/botstickers/issues\n');
watchStopRequest();
connectToWhatsApp();
