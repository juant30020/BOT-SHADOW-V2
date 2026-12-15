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
const { getMessageContent, dualUploadParentId } = require('./utils/common');
const { loadBaileys } = require('./utils/baileys');
const { checkRateLimit, shouldNotifyLimit, rateLimitMessage, HEAVY_COMMANDS, STICKER_COMMANDS } = require('./utils/rateLimit');
const { isOwner, isOwnerMessage, addOwner, OWNERS } = require('./config/owner');
const { isChatAllowed, getSetting } = require('./config/settings');
const { commandRegistry } = require('./core/commandRegistry');
const { loadPlugins } = require('./core/pluginCatalog');
const { canUseModule } = require('./core/accessControl');
const { notifications } = require('./notifications/service');
const { findLink } = require('./utils/linkMedia');
const { installSoundStickerSupport, rememberSoundSticker } = require('./utils/soundSticker');
const { installSendLimiter } = require('./utils/sendLimiter');
const { installGroupCache, cachedGroupMetadata, getCachedGroupMetadata } = require('./utils/groupCache');
const { startTempCleaner } = require('./utils/tempCleaner');
const { installPendingProgress } = require('./utils/pendingProgress');
const { installFluentFfmpegQueue, runWithPriority } = require('./utils/ffmpegQueue');
const { dialogService } = require('./core/dialogService');
const { acquire: acquireInstanceLock } = require('./utils/instanceLock');
const { startControlCenter } = require('./control-center');
const { runWithAiContext } = require('./services/aiProvider');
installFluentFfmpegQueue();

let instanceLock;
try {
  instanceLock = acquireInstanceLock(__dirname);
  console.log(`[SHADOW] Instancia única activa. PID ${process.pid}.`);
} catch (error) {
  console.error(`[SHADOW] ${error.message}`);
  process.exit(error.name === 'InstanceLockError' ? 42 : 1);
}

const { purgaPlugin, groupPlugin } = loadPlugins(commandRegistry);
let controlCenter = null;

function elapsedMs(since) {
  return Math.max(0, Date.now() - since);
}

const AUTH_DIR = path.join(__dirname, 'baileys_auth_info');
const QR_FILE = path.join(__dirname, 'qr.txt');
let pairingNumber = (process.env.PAIRING_NUMBER || '').replace(/\D/g, '');
let pairingAsked = !!pairingNumber;
let sessionReset = false;
let wasConnected = false;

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

function askPairingNumber() {
  if (!process.stdin.isTTY) return Promise.resolve('');
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const question = (q) => new Promise((resolve) => rl.question(q, (a) => resolve(String(a || '').trim())));
  const askMode = async () => {
    console.log('\n¿Cómo quieres vincular el bot?');
    console.log('1. Con código');
    console.log('2. Con QR');
    const mode = await question('Escribe 1 o 2: ');
    if (mode === '1' || mode === '2') return mode;
    console.log('Opción no válida.');
    return askMode();
  };
  const askNumber = async () => {
    console.log('\nEscribe el número de WhatsApp del bot todo junto, sin espacios y con el código de país.');
    console.log('Ejemplo: 50212345678 o +50212345678.');
    const num = (await question('Número: ')).replace(/\D/g, '');
    if (num.length >= 8 && num.length <= 15) return confirmNumber(num);
    console.log('Número no válido. Escríbelo todo junto con el código de país, por ejemplo 50212345678 o +50212345678.');
    return askNumber();
  };
  const confirmNumber = async (num) => {
    console.log(`\n¿Estás seguro de que +${num} es el número que vas a vincular?`);
    console.log('Si te equivocaste, el código no va a funcionar y vas a tener que cerrar el bot y empezar otra vez.');
    return (await confirmWithEnter(rl)) ? num : askNumber();
  };
  return askMode()
    .then((mode) => (mode === '1' ? askNumber() : ''))
    .finally(() => rl.close());
}

function askOwnerNumber() {
  if (!process.stdin.isTTY || OWNERS.length) return Promise.resolve();
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('\nAhora escribe TU número personal, el del dueño del bot. No es para vincular: sirve para que el bot te reconozca y puedas usar los comandos de dueño.');
  console.log('Después de esto aparece el QR o el código para vincular.');
  console.log('Escríbelo todo junto, sin espacios y con el código de país. Ejemplo: 50212345678 o +50212345678.');
  const ask = () => new Promise((resolve) => {
    rl.question('Número del dueño: ', (answer) => {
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
let reconnectTimer = null;
let reconnectAttempts = 0;
let pairingRequested = false;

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
  const text = body.replace(/\s+/g, ' ').slice(0, MAX_LOGGED_TEXT);
  return `En ${where}: ${text}`;
}

async function handleMessage(message, session, source = 'live') {
  if (!message?.message) return;
  const fromMe = !!message.key.fromMe;
  if (fromMe && sentIds.has(message.key.id)) return;
  const chatId = message.key.remoteJid;
  if (!chatId || chatId === 'status@broadcast' || chatId.endsWith('@newsletter')) return;

  // LA PURGA observa toda actividad válida antes de decidir si es un comando.
  try { await purgaPlugin?.observeMessage?.(message, session.sock, source); } catch (e) {
    logger.error(`Error registrando LA PURGA: ${e.message}`);
    notifications.notify('purga', `No se pudo registrar actividad de LA PURGA: ${e.message}`, { key: `purga-observe:${e?.name || 'Error'}` });
  }
  try { await groupPlugin?.observeMessage?.(message, session.sock); } catch (e) {
    logger.error(`Error en herramientas de grupo: ${e.message}`);
    notifications.notify('errors', `Error en herramientas de grupo: ${e.message}`, { key: `group-observe:${e?.name || 'Error'}` });
  }

  const body = getMessageContent(message);
  const isGroup = chatId.endsWith('@g.us');
  const senderId = (message.key.participant || chatId).replace(/:\d+@/, '@');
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
    if (!policyDecision.silent && policyDecision.replyText) {
      await session.sock.sendMessage(chatId, {
        text: dialogService.render('permission', policyDecision.replyText),
      }, { quoted: message }).catch(() => {});
    }
    return;
  }
  if (!policyDecision && !owner && (plugin.ownerOnly || !isChatAllowed(isGroup, chatId))) return logger.info(commandLog);

  const reply = async (txt) => {
    try {
      const rendered = dialogService.render(plugin.id === 'purga' ? 'notification' : 'result', txt, {
        personality: plugin.id === 'purga' ? 'purga' : 'shadow',
      });
      return await session.sock.sendMessage(chatId, { text: rendered }, { quoted: message });
    } catch (err) {
      logger.error(`Error en reply: ${err.message}`);
    }
  };

  if (!policyDecision && plugin.module && !canUseModule({ module: plugin.module, chatId, isGroup, senderId, key: message.key, owner })) {
    logger.info(`${commandLog} — módulo ${plugin.module} deshabilitado o no permitido`);
    return reply(`El módulo ${plugin.module} no está habilitado para este chat.`);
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
    if (shouldNotifyLimit(limit)) await reply(rateLimitMessage(limit));
    return;
  }

  if (plugin.logsCommand) message.commandLog = commandLog;
  else logger.info(commandLog);

  if (policyDecision?.effectivePrefix) message.effectivePrefix = policyDecision.effectivePrefix;
  const startedAtMs = Date.now();
  try {
    const run = () => withConnectedSocket(session, sock =>
      runWithAiContext({ provider: policyDecision?.effectiveAiProvider }, () =>
        plugin.handler(message, sock, reply, isGroup, body, owner),
      ),
    );
    await (owner ? runWithPriority(run) : run());
    controlCenter?.bridge?.recordCommandExecution?.({
      command: cmd,
      module: plugin.module || plugin.id || 'core',
      groupJid: isGroup ? chatId : null,
      durationMs: elapsedMs(startedAtMs),
      ok: true,
    });
    notifications.notify('activity', `Comando ${plugin.id || plugin.command} ejecutado en ${isGroup ? 'grupo' : 'chat privado'}.`, {
      key: `activity:${chatId}:${plugin.id || plugin.command}`,
    });
    if (plugin.id === 'purga' || plugin.command === '#purga') {
      notifications.notify('purga', 'Se ejecutó un comando autorizado de LA PURGA.', {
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
    logger.error(`Error ejecutando ${cmd}: ${e?.stack || e}`);
    notifications.notify('errors', `Error en ${plugin.id || plugin.command}: ${e?.message || e}`, { key: `command:${plugin.id || plugin.command}:${e?.name || 'Error'}` });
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

function scheduleReconnect() {
  if (reconnectTimer) return;
  if (activeSession?.sock?.noReconnectForAuth === true) return;
  const delay = Math.min(5000 * (2 ** reconnectAttempts), 5 * 60 * 1000);
  reconnectAttempts++;
  logger.info(`Nuevo intento de conexión en ${Math.round(delay / 1000)} segundos.`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToWhatsApp();
  }, delay);
}

async function connectToWhatsApp() {
  if (connectionInProgress) return;
  connectionInProgress = true;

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
      ? pino({ level: 'debug' }, pino.destination(path.join(__dirname, 'logs', 'baileys-debug.log')))
      : pino({ level: 'silent' });
    let { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    if (!isLinked(state.creds) && !pairingAsked) {
      pairingAsked = true;
      pairingNumber = await askPairingNumber();
      await askOwnerNumber();
    }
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

    if (!isLinked(state.creds) && !pairingRequested) {
      if (pairingNumber) {
        pairingRequested = true;
        setTimeout(async () => {
          try {
            const code = (await currentSock.requestPairingCode(pairingNumber)).match(/.{1,4}/g).join('-');
            console.log(`\nCódigo de vinculación: ${code}`);
            console.log('En WhatsApp: Dispositivos vinculados > Vincular un dispositivo > Vincular con el número de teléfono.');
            console.log('Después de poner el código, vuelve aquí y no cierres el bot hasta que diga "Bot Conectado".');
            console.log(`Si WhatsApp dice que el código no es válido, revisa que el número +${pairingNumber} esté bien escrito.`);
            const startCmd = process.platform === 'win32' ? 'abre iniciar.bat' : 'escribe: bash start.sh';
            console.log(`Si está mal, cierra el bot con Ctrl+C y vuelve a iniciarlo para escribirlo otra vez (${startCmd}).`);
          } catch (e) {
            pairingRequested = false;
            logger.error(`No se pudo pedir el código de vinculación: ${e.message}`);
          }
        }, 3000);
      }
    }

    currentSock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (currentSock !== activeSession.sock) return;
      if (qr && !pairingNumber) {
        qrcode.generate(qr, { small: true });
        try { fs.writeFileSync(QR_FILE, qr); } catch {}
        logger.info('QR nuevo listo para escanear (qr.txt).');
      }

      if (connection === 'close') {
        Promise.resolve(purgaPlugin?.connectionClosed?.()).catch((e) => logger.error(`Error registrando desconexión de LA PURGA: ${e.message}`));
        notifications.setSocket(null);
        session.connected = false;
        const error = lastDisconnect?.error;
        const code = error?.output?.statusCode ?? error?.data?.reason ?? error?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        logger.warn(`Conexión cerrada. Código: ${code}. Detalle: ${error?.message || 'sin detalle'}.`);
        controlCenter?.bridge?.updateConnection?.({ connected: false, code: code ?? null });
        notifications.notify('connection', `Conexión cerrada (código ${code ?? 'desconocido'}).`, { key: `connection-closed:${code ?? 'unknown'}` });
        if (code === 403) logger.error('Código 403: WhatsApp suspendió este número.');
        if (code === 401 || code === 403) activeSession.sock.noReconnectForAuth = true;
        if (loggedOut) {
          activeSession = newCommandSession();
          wakeSession(session);
          if (wasConnected) {
            logger.error('WhatsApp cerró la sesión del bot. Hay que vincularlo otra vez.');
          } else {
            logger.error('La vinculación no se completó y WhatsApp cerró la sesión.');
            console.log('Suele pasar si el bot se cerró mientras WhatsApp cargaba o si falló el internet. Vamos a intentarlo otra vez.');
            console.log('Si vuelve a pasar, vincula con QR escaneándolo desde otro celular o la computadora.');
          }
          wasConnected = false;
          pairingRequested = false;
          pairingAsked = !!process.env.PAIRING_NUMBER;
          if (!pairingAsked) pairingNumber = '';
          reconnectAttempts = 0;
          logger.error('Intervención humana requerida: no se borró la sesión ni se creó una nueva.');
          if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
          return;
        }

        if (code === DisconnectReason.restartRequired) reconnectAttempts = 0;

        if (!isLinked(state.creds)) pairingRequested = false;
        scheduleReconnect();
        currentSock.ev.flush();
      }

      if (connection === 'open') {
        const reconnecting = wasConnected;
        session.connected = true;
        wakeSession(session);
        wasConnected = true;
        reconnectAttempts = 0;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        try { fs.unlinkSync(QR_FILE); } catch {}
        logger.info('Bot Conectado');
        controlCenter?.bridge?.updateConnection?.({ connected: true });
        Promise.resolve(controlCenter?.bridge?.syncDirectoryFromSocket?.()).catch(() => {});
        startTempCleaner();
        notifications.setSocket(currentSock);
        if (reconnecting) notifications.notify('connection', 'Conexión de WhatsApp restablecida.', { key: 'connection-restored' });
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
    scheduleReconnect();
  } finally {
    connectionInProgress = false;
  }
}

process.on('unhandledRejection', (r) => logger.error(`Unhandled Rejection: ${r?.stack || r}`));
process.on('uncaughtException', (e) => logger.error(`Uncaught Exception: ${e?.stack || e}`));

let closing = false;
function gracefulShutdown(signal) {
  if (closing) return;
  closing = true;
  logger.info(`Cierre seguro solicitado: ${signal}.`);
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  try { activeSession.sock?.ev?.removeAllListeners?.(); } catch {}
  try { activeSession.sock?.end?.(undefined); } catch {}
  try { purgaPlugin?.getService?.()?.store?.flush?.(); } catch {}
  try { commandRegistry.findPlugin('ai')?.flushMemory?.(); } catch {}
  Promise.resolve(controlCenter?.stop?.()).catch(() => {}).finally(() => {
    try { instanceLock?.release(); } catch {}
    setTimeout(() => process.exit(42), 1500);
  });
}
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

if (process.env.SHADOW_PANEL_ENABLED !== '0') {
  Promise.resolve(startControlCenter({
    store: integrationStore,
    registry: commandRegistry,
    notificationCenter: notifications,
    getSession: () => activeSession,
    getReconnectAttempts: () => reconnectAttempts,
    purgaService: purgaPlugin?.getService?.(),
  })).then(instance => {
    controlCenter = instance;
    if (instance?.listening) {
      logger.info(`[SHADOW CONTROL CENTER] Panel activo en http://${instance.listening.host}:${instance.listening.port}`);
    }
  }).catch(error => {
    logger.error(`[SHADOW CONTROL CENTER] No se pudo iniciar el servidor web: ${error?.message || error}`);
  });
}

console.log('Si encuentras un error, avísalo en https://github.com/opgbl/botstickers/issues\n');
connectToWhatsApp();
