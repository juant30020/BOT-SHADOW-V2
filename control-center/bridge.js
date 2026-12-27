'use strict';

const EventEmitter = require('events');
const os = require('os');
const { integrationStore } = require('../config/integration');
const { getPolicyModules, getGroupRole } = require('../core/accessControl');
const { commandName, commandPluginKey, commandRegistry } = require('../core/commandRegistry');
const { buildCommandInventory } = require('../core/commandInventory');
const { HELP } = require('../plugins/menu');
const { notifications } = require('../notifications/service');
const { getCachedGroupMetadata, cachedGroupList } = require('../utils/groupCache');
const { HttpInputError, redactSensitive } = require('./security');
const { getWakaruAudit } = require('./wakaru');
const { identity } = require('../services/identity');
const { groupDataStore } = require('../services/groupDataStore');

const PHOTO_TTL_MS = 6 * 60 * 60_000;
const CONFIG_NOTICE_MS = 10 * 60_000;

function createControlCenterBridge({
  db,
  telemetry,
  errorCenter,
  store = integrationStore,
  registry = commandRegistry,
  notificationCenter = notifications,
} = {}) {
  const events = new EventEmitter();
  let getSessionFn = () => ({ connected: false, sock: null });
  let getReconnectAttemptsFn = () => 0;
  let purgaServiceRef = null;
  let whatsappState = {
    connected: false,
    phoneNumber: null,
    lastDisconnectCode: null,
    lastDisconnectAt: null,
    lastConnectedAt: null,
  };
  const photoCache = new Map();
  let controls = {};
  let pendingUrl = null;

  function ownerJid() {
    const number = String(store.get().identity?.ownerNumber || process.env.OWNER_NUMBERS || '')
      .split(',')[0].replace(/\D/g, '');
    return number.length >= 8 ? `${number}@s.whatsapp.net` : null;
  }

  async function notifyOwner(text) {
    const session = getSessionFn();
    const jid = ownerJid();
    if (!session?.connected || !session?.sock || !jid || typeof session.sock.sendMessage !== 'function') return false;
    try {
      await session.sock.sendMessage(jid, { text: String(text).slice(0, 3500) });
      return true;
    } catch (error) {
      errorCenter?.capture?.({ level: 'warn', module: 'whatsapp-sync', errorType: error.name || 'NotifyOwnerError', message: error.message });
      return false;
    }
  }

  function attachRuntime({ getSession, getReconnectAttempts, purgaService, controls: runtimeControls } = {}) {
    if (typeof getSession === 'function') getSessionFn = getSession;
    if (typeof getReconnectAttempts === 'function') getReconnectAttemptsFn = getReconnectAttempts;
    if (purgaService) purgaServiceRef = purgaService;
    if (runtimeControls) controls = runtimeControls;
  }

  function assertControl(name) {
    if (typeof controls[name] !== 'function') throw new HttpInputError('Esta acción solo está disponible con SHADOW en marcha.', 409);
  }

  /** Acciones reales sobre el proceso: reconnect, relink, restart, stop y requestPairing. */
  async function control(name, ...args) {
    assertControl(name);
    try { return await controls[name](...args); } catch (error) { throw new HttpInputError(error.message, 409); }
  }

  function connection() {
    if (typeof controls.getConnection === 'function') return controls.getConnection();
    const connected = Boolean(getSessionFn()?.connected);
    return { phase: connected ? 'open' : 'starting', detail: connected ? 'WhatsApp conectado.' : 'Sin información de la conexión.', qr: null };
  }

  function publishConnection() { events.emit('connection', getStatus()); }

  /** Entrega la dirección remota al propietario por WhatsApp; si no hay conexión, al volver. */
  async function shareUrl(url) {
    pendingUrl = null;
    if (url && !await notifyOwner(`🌐 Panel de SHADOW disponible fuera de casa:\n${url}\n\nPide tu contraseña. No compartas este enlace.`)) pendingUrl = url;
  }

  function currentPhone() {
    const session = getSessionFn();
    const rawId = session?.sock?.user?.id || '';
    if (!rawId) return whatsappState.phoneNumber;
    return String(rawId).split('@')[0].split(':')[0].replace(/\D/g, '') || whatsappState.phoneNumber;
  }

  function updateConnection({ connected, code = null, phoneNumber = null }) {
    whatsappState.connected = Boolean(connected);
    if (phoneNumber) whatsappState.phoneNumber = phoneNumber;
    if (connected) {
      whatsappState.lastConnectedAt = Date.now();
      whatsappState.phoneNumber = currentPhone();
      if (pendingUrl) shareUrl(pendingUrl);
    } else {
      whatsappState.lastDisconnectCode = code;
      whatsappState.lastDisconnectAt = Date.now();
      telemetry?.recordReconnect?.();
    }
    events.emit('connection', getStatus());
  }

  function observeMessage({ chatId, senderId, phone = null, lid = null, pushName = null, isGroup = false, isCommand = false }) {
    telemetry?.recordMessage?.();
    if (!senderId) return;
    const cleanPhone = phone || (String(senderId).endsWith('@s.whatsapp.net') ? String(senderId).split('@')[0].split(':')[0].replace(/\D/g, '') : null);
    const cleanLid = lid || (String(senderId).endsWith('@lid') ? String(senderId).split('@')[0].split(':')[0] : null);
    db?.upsertContact?.({
      jid: senderId,
      phone: cleanPhone,
      lid: cleanLid,
      name: pushName || null,
      groupJid: isGroup ? chatId : null,
      isCommand,
    });
  }

  function recordCommandExecution({ command, module = 'core', groupJid = null, durationMs, ok = true, error = null }) {
    telemetry?.recordCommand?.({ command, module, groupJid, durationMs, ok });
    if (error) {
      errorCenter?.capture?.({
        level: 'error',
        module: module || 'commands',
        groupJid,
        errorType: error.name || 'CommandError',
        message: error.message || String(error),
        stack: error.stack || null,
        context: { command },
      });
    }
    events.emit('activity', { command, module, groupJid, durationMs, ok, at: Date.now() });
  }

  function publishOperation(operation) {
    events.emit('operation', { ...operation, at: operation?.at || Date.now() });
  }

  function attachConfigSync() {
    if (!store?.events?.on) return () => {};
    let lastNoticeAt = 0;
    let silenced = 0;
    let summaryTimer = null;
    // El primer cambio avisa al momento; una tanda de ajustes se resume en un solo mensaje.
    const announce = source => {
      if (Date.now() - lastNoticeAt > CONFIG_NOTICE_MS) {
        lastNoticeAt = Date.now();
        Promise.resolve(notifyOwner(`SHADOW // Configuración actualizada\nOrigen: ${source}\nEl cambio ya está aplicado.`)).catch(() => {});
        return;
      }
      silenced++;
      clearTimeout(summaryTimer);
      summaryTimer = setTimeout(() => {
        const count = silenced;
        silenced = 0;
        lastNoticeAt = Date.now();
        Promise.resolve(notifyOwner(`SHADOW // ${count} cambio${count === 1 ? '' : 's'} más de configuración aplicado${count === 1 ? '' : 's'}.`)).catch(() => {});
      }, 2 * 60_000);
      summaryTimer.unref?.();
    };
    const onChange = change => {
      const source = change?.source || 'runtime';
      publishOperation({ operationId: `config:${change?.at || Date.now()}`, kind: 'config', status: 'ok', progress: 100, stage: 'Configuración sincronizada', source });
      announce(source);
    };
    store.events.on('change', onChange);
    return () => { clearTimeout(summaryTimer); store.events.off('change', onChange); };
  }

  function getStatus() {
    const session = getSessionFn();
    const config = store.get();
    const connected = Boolean(session?.connected);
    const snapshot = telemetry?.getLastSnapshot?.() || {};
    const live = connection();
    return {
      shadow: {
        name: config.identity?.name || 'SHADOW',
        alterEgo: config.identity?.alterEgo || 'LA PURGA',
        prefix: config.prefixes?.[0] || '#',
        setupComplete: Boolean(config.setupComplete),
        nodeVersion: process.version,
        uptimeSec: snapshot.uptimeSec || Math.floor(process.uptime()),
      },
      whatsapp: {
        connected,
        phoneNumber: connected ? (currentPhone() || null) : null,
        reconnectAttempts: getReconnectAttemptsFn(),
        lastConnectedAt: whatsappState.lastConnectedAt,
        lastDisconnectAt: whatsappState.lastDisconnectAt,
        lastDisconnectCode: whatsappState.lastDisconnectCode,
        phase: live.phase,
        detail: live.detail,
        nextRetryAt: live.nextRetryAt || null,
        hasQr: Boolean(live.qr),
        linked: live.linked ?? connected,
      },
      providers: {
        ai: config.providers?.ai || 'groq',
        downloads: config.providers?.downloads || 'wakafy',
        groqConfigured: Boolean(process.env.GROQ_API_KEY && process.env.GROQ_MODEL),
        wakafyConfigured: Boolean(process.env.WAKAFY_API_KEY),
      },
      notifications: notificationCenter.status(),
      telemetry: snapshot,
    };
  }

  async function listGroups({ withPhotos = false } = {}) {
    const session = getSessionFn();
    const config = store.get();
    const overrides = new Map(db.listGroupOverrides().map(item => [item.jid, item]));
    let participated = {};
    // Solo con la lista de WhatsApp delante se puede afirmar que el bot ya no está en un grupo.
    let known = false;
    if (session?.connected && typeof session?.sock?.groupFetchAllParticipating === 'function') {
      try {
        participated = await cachedGroupList(session.sock);
        known = Object.keys(participated || {}).length > 0;
      } catch (error) {
        errorCenter?.capture?.({
          level: 'warn',
          module: 'groups',
          errorType: error.name || 'GroupFetchError',
          message: `No se pudieron listar grupos desde Baileys: ${error.message}`,
        });
      }
    }

    const allJids = new Set([
      ...Object.keys(participated || {}),
      ...Object.keys(config.policies || {}),
      ...Object.keys(config.groupFeatures || {}),
      ...(config.settings?.allowedGroups || []),
      ...overrides.keys(),
    ]);

    const savedNames = new Map(await Promise.all([...allJids].filter(jid => jid?.endsWith('@g.us') && !participated?.[jid])
      .map(async jid => [jid, await groupDataStore.savedSubject(jid).catch(() => null)])));
    const groups = [];
    for (const jid of allJids) {
      if (!jid || !jid.endsWith('@g.us')) continue;
      const live = participated?.[jid] || getCachedGroupMetadata(jid, session?.sock);
      const participants = Array.isArray(live?.participants) ? live.participants : [];
      const admins = participants.filter(p => p.admin === 'admin' || p.admin === 'superadmin').map(p => p.id);
      const override = overrides.get(jid)?.config || null;
      const role = getGroupRole(jid, config);
      const allowedList = config.settings?.allowedGroups || [];
      const botAllowed = config.settings?.groups !== false
        && !override?.blocked
        && (!allowedList.length || allowedList.includes(jid));

      const photoUrl = withPhotos ? await getPhoto(jid) : photoCache.get(jid)?.url || null;

      const recentErrors = db.listErrors({ groupJid: jid, limit: 5 }).items;
      const baseModules = getPolicyModules(jid, true, config);
      const effectiveModules = [...new Set([
        ...baseModules.filter(mod => override?.modules?.[mod] !== false),
        ...Object.entries(override?.modules || {}).filter(([, enabled]) => enabled === true).map(([mod]) => mod),
      ])];
      groups.push({
        jid,
        name: live?.subject || savedNames.get(jid) || 'Grupo sin nombre',
        named: Boolean(live?.subject || savedNames.get(jid)),
        live: Boolean(participated?.[jid]),
        member: known ? Boolean(participated[jid]) : null,
        participantCount: participants.length,
        adminCount: admins.length,
        admins,
        adminNames: admins.map(id => personName(id)),
        photoUrl,
        role,
        botAllowed,
        allowListed: allowedList.includes(jid),
        blocked: Boolean(override?.blocked),
        modules: effectiveModules,
        features: config.groupFeatures?.[jid] || {},
        override,
        recentErrorsCount: recentErrors.length,
        recentErrors,
      });
    }
    return groups.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  function getGroupEffectiveConfig(jid) {
    const config = store.get();
    const override = db.getGroupOverride(jid)?.config || null;
    const baseModules = {};
    for (const mod of ['downloads', 'ai', 'hd', 'groups']) {
      baseModules[mod] = config.modules[mod] !== false && getPolicyModules(jid, true, config).includes(mod);
    }
    return {
      jid,
      global: {
        prefix: config.prefixes?.[0] || '#',
        rateLimit: config.settings?.rateLimit !== false,
        providers: { ...config.providers },
        modules: baseModules,
        features: config.groupFeatures?.[jid] || {},
      },
      override,
      effective: {
        prefix: override?.prefix || config.prefixes?.[0] || '#',
        rateLimit: override?.rateLimit ?? (config.settings?.rateLimit !== false),
        blocked: Boolean(override?.blocked),
        providers: {
          ai: override?.providers?.ai || config.providers.ai,
          downloads: override?.providers?.downloads || config.providers.downloads,
        },
        modules: { ...baseModules, ...(override?.modules || {}) },
        tools: { ...(config.groupFeatures?.[jid] || {}), ...(override?.tools || {}) },
      },
    };
  }

  function localNetworkAddresses(port, protocol = 'http') {
    const nets = os.networkInterfaces();
    const urls = [];
    for (const [iface, items] of Object.entries(nets || {})) {
      for (const info of items || []) {
        if (info.family === 'IPv4' && !info.internal) {
          urls.push({ interface: iface, ip: info.address, url: `${protocol}://${info.address}:${port}` });
        }
      }
    }
    return urls;
  }

  function getPurgaSummary() {
    if (!purgaServiceRef) return { available: false };
    try {
      const active = purgaServiceRef.active();
      const latest = active || purgaServiceRef.latest();
      const groups = purgaServiceRef.groups();
      const record = active || latest;
      const people = !active ? [] : purgaServiceRef.store.members(active.id).map(item => ({
        jid: item.jid, name: personName(item.jid), admin: Boolean(item.is_admin), active: Boolean(item.active_at), excluded: Boolean(item.excluded_at), messages: item.messages,
      }));
      return redactSensitive({
        available: true,
        groups,
        active: active ? purgaServiceRef.report(active) : null,
        latest: latest ? { id: latest.id, status: latest.status, started_at: latest.started_at, ends_at: latest.ends_at } : null,
        people,
        history: record ? purgaServiceRef.store.history(record.id, 20) : [],
      });
    } catch (error) {
      return { available: false, error: error.message };
    }
  }

  async function runPurgaAction(action, payload = {}) {
    if (!purgaServiceRef) throw new Error('Servicio LA PURGA no disponible.');
    const session = getSessionFn();
    if (session?.sock) await purgaServiceRef.setSocket(session.sock);
    if (action === 'link') {
      return purgaServiceRef.link(payload.role, payload.jid);
    }
    if (action === 'start') {
      if (!session?.connected || !session?.sock) throw new Error('Conecta WhatsApp antes de iniciar una ronda de LA PURGA.');
      const ownerNumber = store.get().identity?.ownerNumber || 'owner';
      return purgaServiceRef.start(ownerNumber, session.sock);
    }
    if (action === 'notice') {
      if (!session?.connected || !session?.sock) throw new Error('WhatsApp no está conectado para enviar avisos.');
      await purgaServiceRef.manualNotice(payload.scope === 'private' ? 'private' : 'public', payload.text || undefined);
      return { ok: true };
    }
    if (action === 'exclude') {
      return purgaServiceRef.exclude(payload.jid, payload.reason || 'Exclusión desde Control Center');
    }
    if (action === 'finish') {
      if (!session?.connected || !session?.sock) throw new Error('WhatsApp no está conectado para finalizar y enviar reportes.');
      return purgaServiceRef.finish(false);
    }
    if (action === 'cancel') {
      if (!session?.connected || !session?.sock) throw new Error('WhatsApp no está conectado para cancelar y avisar.');
      return purgaServiceRef.cancel();
    }
    throw new Error('Acción de LA PURGA no reconocida.');
  }

  function getCommandsInventory() {
    const config = store.get();
    const inventory = buildCommandInventory(registry, config);
    const pluginMap = new Map();
    for (const plugin of registry.plugins) {
      pluginMap.set(commandPluginKey(plugin), plugin);
    }
    return inventory.map(item => {
      const bare = commandName(item.command);
      const help = HELP[bare];
      const pluginObj = registry.resolve(`${config.prefixes[0]}${bare}`) || pluginMap.get(item.plugin);
      const pluginKey = pluginObj ? commandPluginKey(pluginObj) : item.plugin;
      const canonical = pluginObj ? registry.canonical(pluginObj, item.command) : bare;
      return {
        ...item,
        pluginKey,
        module: pluginObj?.module || item.permission,
        description: help ? help[1] : `Comando de ${item.plugin}`,
        usage: help ? help[2] : item.command,
        category: help ? help[0] : (pluginObj?.module || 'general'),
        ownerOnly: Boolean(pluginObj?.ownerOnly),
        canonical,
        customAliases: pluginObj ? registry.customAliases(pluginObj, config).filter(alias => registry.canonical(pluginObj, alias) === canonical) : [],
        isPrimary: canonical === bare,
      };
    });
  }

  /** Nombre visible de cualquier persona; nunca un identificador interno. */
  function personName(jid) {
    if (jid === 'panel') return 'Panel';
    if (jid === 'report-threshold') return 'Automático (3 denuncias)';
    const found = identity.find(jid);
    return identity.panelName(jid) || (found?.phone ? `+${found.phone}` : 'Sin nombre todavía');
  }

  /** Une en una sola persona sus apariciones como teléfono y como LID. */
  function listPeople({ search = '', groupJid = '', sort = 'recent', limit = 50, offset = 0 } = {}) {
    const people = new Map();
    for (const row of db.listContacts({ groupJid, limit: 100_000 }).items) {
      const known = identity.find(row.phone ? `${row.phone}@s.whatsapp.net` : row.lid ? `${row.lid}@lid` : row.jid);
      const phone = known?.phone || row.phone || null;
      const lid = known?.lid || row.lid || null;
      const key = phone || lid || row.jid;
      const name = known?.savedName || known?.pushName || row.name || null;
      const entry = people.get(key);
      if (!entry) { people.set(key, { ...row, phone, lid, name }); continue; }
      entry.messageCount += row.messageCount;
      entry.commandCount += row.commandCount;
      entry.lastSeenAt = Math.max(entry.lastSeenAt, row.lastSeenAt);
      entry.groups = [...new Set([...entry.groups, ...row.groups])];
      entry.name = entry.name || name;
      if (String(row.jid).endsWith('@s.whatsapp.net')) entry.jid = row.jid;
    }
    const needle = String(search).trim().toLowerCase();
    const all = [...people.values()];
    const items = all.filter(item => !needle || `${item.name || ''} ${item.phone || ''} ${item.lid || ''}`.toLowerCase().includes(needle));
    const order = {
      recent: (a, b) => b.lastSeenAt - a.lastSeenAt,
      messages: (a, b) => b.messageCount - a.messageCount,
      name: (a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1) || String(a.name || '').localeCompare(String(b.name || ''), 'es'),
    };
    items.sort(order[sort] || order.recent);
    return { total: items.length, named: all.filter(item => item.name).length, people: all.length, items: items.slice(offset, offset + limit) };
  }

  /** La primera vez, el directorio de nombres se llena con lo que el panel ya había visto. */
  function hydrateIdentities() {
    if (identity.loadedFromDisk) return 0;
    const rows = db.listContacts({ limit: 100_000 }).items;
    for (const row of rows) identity.learn({ jid: row.jid, phone: row.phone, lid: row.lid, pushName: row.name });
    return rows.length;
  }

  async function listMembers(jid) {
    const live = getCachedGroupMetadata(jid, getSessionFn()?.sock);
    const participants = Array.isArray(live?.participants) ? live.participants
      : groupDataStore.hasData(jid) ? (await groupDataStore.listMembers(jid)).filter(item => item.active) : [];
    const activity = new Map(listPeople({ groupJid: jid, limit: 100_000 }).items.flatMap(item => [item.phone, item.lid].filter(Boolean).map(id => [id, item])));
    return participants.map(item => {
      const id = item.id || item.jid;
      const known = identity.find(id);
      const seen = activity.get(known?.phone) || activity.get(known?.lid);
      return {
        jid: id, name: identity.panelName(id) || item.push_name || item.notify || item.name || null, phone: known?.phone || item.phone || null,
        admin: item.admin || null, messages: seen?.messageCount || 0, lastSeenAt: seen?.messageCount ? seen.lastSeenAt : null,
      };
    }).sort((a, b) => (b.admin ? 1 : 0) - (a.admin ? 1 : 0) || b.messages - a.messages);
  }

  async function refreshGroup(jid) {
    const session = getSessionFn();
    if (!session?.connected || typeof session?.sock?.groupMetadata !== 'function') {
      return getGroupEffectiveConfig(jid);
    }
    try {
      const meta = await session.sock.groupMetadata(jid);
      for (const p of meta?.participants || []) {
        if (!p?.id) continue;
        const participantId = String(p.id);
        const phone = p.phoneNumber
          ? String(p.phoneNumber).split('@')[0].replace(/\D/g, '')
          : (participantId.endsWith('@s.whatsapp.net') ? participantId.split('@')[0].split(':')[0].replace(/\D/g, '') : null);
        const lid = p.lid ? String(p.lid).split('@')[0].split(':')[0] : (participantId.endsWith('@lid') ? participantId.split('@')[0].split(':')[0] : null);
        db?.ensureContactSeen?.({ jid: participantId, phone, lid, groupJid: jid });
      }
      photoCache.delete(jid);
      await getPhoto(jid);
    } catch (error) {
      errorCenter?.capture?.({ level: 'warn', module: 'groups', errorType: 'GroupRefreshError', message: `No se pudo actualizar el grupo: ${error.message}` });
    }
    return getGroupEffectiveConfig(jid);
  }

  async function syncDirectoryFromSocket() {
    const session = getSessionFn();
    if (!session?.connected || typeof session?.sock?.groupFetchAllParticipating !== 'function') return 0;
    try {
      const all = await cachedGroupList(session.sock);
      let count = 0;
      for (const [jid, meta] of Object.entries(all || {})) {
        for (const p of meta?.participants || []) {
          if (!p?.id) continue;
          const participantId = String(p.id);
          const phone = p.phoneNumber
            ? String(p.phoneNumber).split('@')[0].replace(/\D/g, '')
            : (participantId.endsWith('@s.whatsapp.net') ? participantId.split('@')[0].split(':')[0].replace(/\D/g, '') : null);
          const lid = p.lid ? String(p.lid).split('@')[0].split(':')[0] : (participantId.endsWith('@lid') ? participantId.split('@')[0].split(':')[0] : null);
          db?.ensureContactSeen?.({ jid: participantId, phone, lid, groupJid: jid });
          count++;
        }
      }
      return count;
    } catch {
      return 0;
    }
  }

  async function getPhoto(jid) {
    const cached = photoCache.get(jid);
    if (cached && Date.now() - cached.at < PHOTO_TTL_MS) return cached.url;
    const session = getSessionFn();
    if (!session?.connected || typeof session?.sock?.profilePictureUrl !== 'function') return cached?.url || null;
    // Muchas personas ocultan su foto: el rechazo también se recuerda para no insistir.
    const url = await session.sock.profilePictureUrl(jid, 'image').catch(() => null) || null;
    if (photoCache.size > 3000) photoCache.clear();
    photoCache.set(jid, { url, at: Date.now() });
    return url;
  }

  return {
    events,
    attachRuntime,
    updateConnection,
    observeMessage,
    recordCommandExecution,
    publishOperation,
    attachConfigSync,
    notifyOwner,
    assertControl,
    control,
    connection,
    publishConnection,
    shareUrl,
    personName,
    listPeople,
    listMembers,
    hydrateIdentities,
    getStatus,
    listGroups,
    refreshGroup,
    syncDirectoryFromSocket,
    getPhoto,
    getGroupEffectiveConfig,
    localNetworkAddresses,
    getPurgaSummary,
    runPurgaAction,
    getCommandsInventory,
    getWakaruReport: () => getWakaruAudit({ registry, store }),
    getRegistryCommands: () => registry.plugins.map(plugin => ({
      id: plugin.id || plugin.command,
      command: plugin.command,
      aliases: plugin.aliases || [],
      customAliases: store.get().aliases?.[commandPluginKey(plugin)] || [],
      module: plugin.module || 'utilities',
      ownerOnly: Boolean(plugin.ownerOnly),
    })),
  };
}

module.exports = { createControlCenterBridge };
