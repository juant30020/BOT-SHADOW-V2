'use strict';

const EventEmitter = require('events');
const os = require('os');
const { integrationStore } = require('../config/integration');
const { getPolicyModules, getGroupRole } = require('../core/accessControl');
const { commandName, commandPluginKey, commandRegistry } = require('../core/commandRegistry');
const { buildCommandInventory } = require('../core/commandInventory');
const { HELP } = require('../plugins/menu');
const { notifications } = require('../notifications/service');
const { getCachedGroupMetadata } = require('../utils/groupCache');
const { redactSensitive } = require('./security');
const { getWakaruAudit } = require('./wakaru');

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
  const groupPictureCache = new Map();
  const contactPictureCache = new Map();

  function attachRuntime({ getSession, getReconnectAttempts, purgaService } = {}) {
    if (typeof getSession === 'function') getSessionFn = getSession;
    if (typeof getReconnectAttempts === 'function') getReconnectAttemptsFn = getReconnectAttempts;
    if (purgaService) purgaServiceRef = purgaService;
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

  function getStatus() {
    const session = getSessionFn();
    const config = store.get();
    const connected = Boolean(session?.connected);
    const snapshot = telemetry?.getLastSnapshot?.() || {};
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
    if (session?.connected && typeof session?.sock?.groupFetchAllParticipating === 'function') {
      try {
        participated = await session.sock.groupFetchAllParticipating();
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

      let photoUrl = groupPictureCache.get(jid)?.url || null;
      if (withPhotos && session?.connected && typeof session?.sock?.profilePictureUrl === 'function' && !groupPictureCache.has(jid)) {
        try {
          photoUrl = await session.sock.profilePictureUrl(jid, 'image');
        } catch {
          photoUrl = null;
        }
        groupPictureCache.set(jid, { url: photoUrl, at: Date.now() });
      }

      const recentErrors = db.listErrors({ groupJid: jid, limit: 5 }).items;
      const baseModules = getPolicyModules(jid, true, config);
      const effectiveModules = [...new Set([
        ...baseModules.filter(mod => override?.modules?.[mod] !== false),
        ...Object.entries(override?.modules || {}).filter(([, enabled]) => enabled === true).map(([mod]) => mod),
      ])];
      groups.push({
        jid,
        name: live?.subject || jid,
        participantCount: participants.length,
        adminCount: admins.length,
        admins,
        photoUrl,
        role,
        botAllowed,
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

  function localNetworkAddresses(port) {
    const nets = os.networkInterfaces();
    const urls = [];
    for (const [iface, items] of Object.entries(nets || {})) {
      for (const info of items || []) {
        if (info.family === 'IPv4' && !info.internal) {
          urls.push({ interface: iface, ip: info.address, url: `http://${info.address}:${port}` });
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
      return redactSensitive({
        available: true,
        groups,
        active: active ? purgaServiceRef.report(active) : null,
        latest: latest ? { id: latest.id, status: latest.status, started_at: latest.started_at, ends_at: latest.ends_at } : null,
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
      const pluginObj = registry.resolve(item.command) || pluginMap.get(item.plugin);
      const pluginKey = pluginObj ? commandPluginKey(pluginObj) : item.plugin;
      return {
        ...item,
        pluginKey,
        module: pluginObj?.module || item.permission,
        description: help ? help[1] : `Comando de ${item.plugin}`,
        usage: help ? help[2] : item.command,
        category: help ? help[0] : (pluginObj?.module || 'general'),
        ownerOnly: Boolean(pluginObj?.ownerOnly),
        customAliases: config.aliases?.[pluginKey] || [],
        isPrimary: pluginObj ? commandName(pluginObj.command) === bare : true,
      };
    });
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
        const phone = p.phoneNumber
          ? String(p.phoneNumber).split('@')[0].replace(/\D/g, '')
          : (p.id.endsWith('@s.whatsapp.net') ? p.id.split('@')[0].split(':')[0].replace(/\D/g, '') : null);
        const lid = p.lid ? p.lid.split('@')[0].split(':')[0] : (p.id.endsWith('@lid') ? p.id.split('@')[0].split(':')[0] : null);
        db?.ensureContactSeen?.({ jid: p.id, phone, lid, groupJid: jid });
      }
      if (typeof session.sock.profilePictureUrl === 'function') {
        try {
          const url = await session.sock.profilePictureUrl(jid, 'image');
          groupPictureCache.set(jid, { url, at: Date.now() });
        } catch {}
      }
    } catch {}
    return getGroupEffectiveConfig(jid);
  }

  async function syncDirectoryFromSocket() {
    const session = getSessionFn();
    if (!session?.connected || typeof session?.sock?.groupFetchAllParticipating !== 'function') return 0;
    try {
      const all = await session.sock.groupFetchAllParticipating();
      let count = 0;
      for (const [jid, meta] of Object.entries(all || {})) {
        for (const p of meta?.participants || []) {
          if (!p?.id) continue;
          const phone = p.phoneNumber
            ? String(p.phoneNumber).split('@')[0].replace(/\D/g, '')
            : (p.id.endsWith('@s.whatsapp.net') ? p.id.split('@')[0].split(':')[0].replace(/\D/g, '') : null);
          const lid = p.lid ? p.lid.split('@')[0].split(':')[0] : (p.id.endsWith('@lid') ? p.id.split('@')[0].split(':')[0] : null);
          db?.ensureContactSeen?.({ jid: p.id, phone, lid, groupJid: jid });
          count++;
        }
      }
      return count;
    } catch {
      return 0;
    }
  }

  async function getContactPhoto(jid) {
    const cached = contactPictureCache.get(jid);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.url;
    const session = getSessionFn();
    if (!session?.connected || typeof session?.sock?.profilePictureUrl !== 'function') return null;
    try {
      const url = await session.sock.profilePictureUrl(jid, 'image');
      contactPictureCache.set(jid, { url, at: Date.now() });
      return url;
    } catch {
      contactPictureCache.set(jid, { url: null, at: Date.now() });
      return null;
    }
  }

  return {
    events,
    attachRuntime,
    updateConnection,
    observeMessage,
    recordCommandExecution,
    getStatus,
    listGroups,
    refreshGroup,
    syncDirectoryFromSocket,
    getContactPhoto,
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
