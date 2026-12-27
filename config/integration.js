'use strict';

const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { INTEGRATION_FILE } = require('./paths');

const DEFAULTS = Object.freeze({
  version: 1,
  prefixes: ['#'],
  aliases: {},
  modules: { downloads: true, ai: true, hd: false, groups: false },
  groups: { primary: null, admin: null, purga: null },
  policies: {},
  groupFeatures: {},
  notificationCategories: {
    errors: true,
    purga: true,
    connection: true,
    security: true,
    activity: false,
    downloads: true,
  },
  activityNotificationsConfigured: false,
  botAdmins: [],
  identity: { name: 'SHADOW', alterEgo: 'LA PURGA', ownerNumber: null },
  settings: {
    groups: true,
    private: true,
    rateLimit: false,
    allowedGroups: [],
    packName: null,
    packAuthor: null,
    stickerSeconds: 20,
    longForAll: false,
  },
  providers: { ai: 'groq', downloads: 'wakafy' },
  setupComplete: false,
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalize(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('La configuración de integración debe ser un objeto JSON.');
  }
  const result = {
    ...clone(DEFAULTS),
    ...value,
    aliases: { ...DEFAULTS.aliases, ...(value.aliases || {}) },
    modules: { ...DEFAULTS.modules, ...(value.modules || {}) },
    groups: { ...DEFAULTS.groups, ...(value.groups || {}) },
    policies: { ...(value.policies || {}) },
    groupFeatures: { ...(value.groupFeatures || {}) },
    notificationCategories: {
      ...DEFAULTS.notificationCategories,
      ...(value.notificationCategories || {}),
    },
    activityNotificationsConfigured: typeof value.activityNotificationsConfigured === 'boolean'
      ? value.activityNotificationsConfigured
      : false,
    botAdmins: Array.isArray(value.botAdmins) ? [...new Set(value.botAdmins.map(String))] : [],
    identity: {
      name: typeof value.identity?.name === 'string' && value.identity.name.trim() ? value.identity.name.trim() : DEFAULTS.identity.name,
      alterEgo: typeof value.identity?.alterEgo === 'string' && value.identity.alterEgo.trim() ? value.identity.alterEgo.trim() : DEFAULTS.identity.alterEgo,
      ownerNumber: typeof value.identity?.ownerNumber === 'string' ? value.identity.ownerNumber.replace(/\D/g, '') || null : null,
    },
    providers: {
      ai: typeof value.providers?.ai === 'string' ? value.providers.ai : DEFAULTS.providers.ai,
      downloads: typeof value.providers?.downloads === 'string' ? value.providers.downloads : DEFAULTS.providers.downloads,
    },
    setupComplete: typeof value.setupComplete === 'boolean' ? value.setupComplete : false,
    settings: {
      groups: typeof value.settings?.groups === 'boolean' ? value.settings.groups : DEFAULTS.settings.groups,
      private: typeof value.settings?.private === 'boolean' ? value.settings.private : DEFAULTS.settings.private,
      rateLimit: typeof value.settings?.rateLimit === 'boolean' ? value.settings.rateLimit : DEFAULTS.settings.rateLimit,
      allowedGroups: Array.isArray(value.settings?.allowedGroups)
        ? [...new Set(value.settings.allowedGroups.map(String).filter(Boolean))]
        : [...DEFAULTS.settings.allowedGroups],
      packName: typeof value.settings?.packName === 'string' ? value.settings.packName : null,
      packAuthor: typeof value.settings?.packAuthor === 'string' ? value.settings.packAuthor : null,
      stickerSeconds: Number.isInteger(value.settings?.stickerSeconds) ? value.settings.stickerSeconds : DEFAULTS.settings.stickerSeconds,
      longForAll: typeof value.settings?.longForAll === 'boolean' ? value.settings.longForAll : DEFAULTS.settings.longForAll,
    },
  };
  if (Array.isArray(value.prefixes) && value.prefixes.length) {
    if (value.prefixes.some(prefix => typeof prefix !== 'string' || !prefix.trim())) {
      throw new TypeError('Debe existir exactamente un prefijo global de 1 a 4 caracteres de puntuación.');
    }
    const preferred = value.prefixes.find(prefix => typeof prefix === 'string' && prefix !== '.' && prefix !== '/');
    result.prefixes = [preferred && /^[^\p{L}\p{N}\s]{1,4}$/u.test(preferred) ? preferred : '#'];
  } else {
    result.prefixes = ['#'];
  }
  for (const [command, aliases] of Object.entries(result.aliases)) {
    if (Array.isArray(aliases)) {
      result.aliases[command] = [...new Set(aliases
        .map(alias => String(alias || '').replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase())
        .filter(Boolean))];
    }
  }
  if (!Array.isArray(result.prefixes) || result.prefixes.length !== 1
    || typeof result.prefixes[0] !== 'string'
    || !/^[^\p{L}\p{N}\s]{1,4}$/u.test(result.prefixes[0])) {
    throw new TypeError('Debe existir exactamente un prefijo global de 1 a 4 caracteres de puntuación.');
  }
  for (const [command, aliases] of Object.entries(result.aliases)) {
    if (!/^[\p{L}\p{N}][\p{L}\p{N}+_-]*$/u.test(command) || !Array.isArray(aliases)
      || aliases.some(alias => typeof alias !== 'string' || !alias.trim() || /\s/.test(alias))) {
      throw new TypeError(`Alias inválidos para el comando "${command}".`);
    }
  }
  for (const value of Object.values(result.modules)) {
    if (typeof value !== 'boolean') throw new TypeError('Los módulos deben configurarse como on/off.');
  }
  for (const [role, jid] of Object.entries(result.groups)) {
    if (!['primary', 'admin', 'purga'].includes(role) || (jid !== null && (typeof jid !== 'string' || !jid.endsWith('@g.us')))) {
      throw new TypeError(`Identificador de grupo inválido para "${role}".`);
    }
  }
  for (const [jid, policy] of Object.entries(result.policies)) {
    if (!jid.endsWith('@g.us') || !policy || (policy.modules && (!Array.isArray(policy.modules)
      || policy.modules.some(module => typeof module !== 'string')))) {
      throw new TypeError(`Política de grupo inválida para "${jid}".`);
    }
  }
  for (const [jid, features] of Object.entries(result.groupFeatures)) {
    if (!jid.endsWith('@g.us') || !features
      || Object.entries(features).some(([key, value]) =>
        /^(?:welcome|goodbye|antilink|antidelete|hidetag|kick|add|promote|demote)$/.test(key)
          ? typeof value !== 'boolean'
          : /Message$/.test(key) ? typeof value !== 'string' : false)) {
      throw new TypeError(`Configuración de herramientas de grupo inválida para "${jid}".`);
    }
  }
  for (const value of Object.values(result.notificationCategories)) {
    if (typeof value !== 'boolean') throw new TypeError('Las categorías de notificación deben ser booleanas.');
  }
  if (result.identity.ownerNumber !== null && (result.identity.ownerNumber.length < 8 || result.identity.ownerNumber.length > 15)) {
    throw new TypeError('identity.ownerNumber debe contener un número telefónico válido.');
  }
  if (!['groq', 'wakafy', 'openai-compatible'].includes(result.providers.ai)) {
    throw new TypeError('El proveedor de IA debe ser groq, wakafy u openai-compatible.');
  }
  if (!['wakafy'].includes(result.providers.downloads)) {
    throw new TypeError('El proveedor de descargas debe estar soportado por SHADOW.');
  }
  return result;
}

function createIntegrationStore(file = INTEGRATION_FILE) {
  let state = clone(DEFAULTS);
  const events = new EventEmitter();

  function load() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      let value;
      try {
        value = JSON.parse(raw);
      } catch {
        const backup = `${file}.corrupt-${Date.now()}`;
        fs.copyFileSync(file, backup);
        state = clone(DEFAULTS);
        return clone(state);
      }
      if (!value.settings) {
        const legacyFile = path.join(path.dirname(file), 'settings.json');
        if (fs.existsSync(legacyFile)) {
          try {
            const legacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
            value.settings = { ...clone(DEFAULTS.settings), ...(legacy && typeof legacy === 'object' ? legacy : {}) };
            fs.copyFileSync(legacyFile, `${legacyFile}.migrated-${Date.now()}`);
          } catch {}
        }
      }
      state = normalize(value);
      if (value.settings && fs.existsSync(path.join(path.dirname(file), 'settings.json'))) {
        save(state);
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        const legacyFile = path.join(path.dirname(file), 'settings.json');
        if (fs.existsSync(legacyFile)) {
          try {
            const legacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
            const migrated = clone(DEFAULTS);
            migrated.settings = { ...clone(DEFAULTS.settings), ...(legacy && typeof legacy === 'object' ? legacy : {}) };
            fs.copyFileSync(legacyFile, `${legacyFile}.migrated-${Date.now()}`);
            state = normalize(migrated);
            save(state);
          } catch {}
        }
        return clone(state);
      }
      throw new Error(`No se pudo cargar ${file}: ${error.message}`, { cause: error });
    }
    return clone(state);
  }

  function save(next, meta = {}) {
    const validated = normalize(next);
    const directory = path.dirname(file);
    const temporary = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(directory, { recursive: true });
    try {
      fs.writeFileSync(temporary, JSON.stringify(validated, null, 2), { mode: 0o600 });
      fs.renameSync(temporary, file);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch {}
      throw new Error(`No se pudo guardar ${file}: ${error.message}`, { cause: error });
    }
    state = validated;
    events.emit('change', { config: clone(state), source: meta?.source || 'unknown', at: Date.now() });
    return clone(state);
  }

  return {
    load,
    get() { return clone(state); },
    validate(value) { return normalize(value); },
    update(mutator, meta = {}) {
      const next = clone(state);
      mutator(next);
      return save(next, meta);
    },
    save,
    events,
    file,
  };
}

const integrationStore = createIntegrationStore();
integrationStore.load();

module.exports = { DEFAULTS, createIntegrationStore, integrationStore };
