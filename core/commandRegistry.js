'use strict';

const { integrationStore } = require('../config/integration');

function commandName(token) {
  return String(token || '').replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase();
}

function prefixedName(prefix, token) {
  return `${prefix}${commandName(token)}`;
}

function oldPrefixUsed(token) {
  return /^[.\/]/u.test(String(token || '').trim());
}

function commandPluginKey(plugin) {
  return plugin.id || commandName(plugin.command);
}

// Archivos que reúnen comandos distintos: allí cada nombre es un comando propio, no un alias.
const SUITES = new Set(['grupos', 'help', 'social', 'module-management', 'admin-control', 'group-tools']);
const SYNONYMS = { ayuda: 'menu', help: 'menu', comandos: 'menu', verision: 'version', unban: 'deban', 'duración': 'duracion' };

const isSuite = plugin => SUITES.has(commandPluginKey(plugin));

/** Nombre principal de un comando: una restricción sobre #ai también vale para #ia y para los alias propios. */
function canonicalCommand(plugin, token) {
  const bare = commandName(token);
  if (!plugin) return bare;
  const own = [plugin.command, ...(plugin.aliases || [])].some(item => commandName(item) === bare);
  if (own && isSuite(plugin)) return SYNONYMS[bare] || bare;
  return commandName(plugin.command);
}

class CommandRegistry {
  constructor(store = integrationStore) {
    this.store = store;
    this.plugins = [];
    this.commands = new Map();
  }

  register(plugin) {
    if (!plugin || typeof plugin.command !== 'string' || typeof plugin.handler !== 'function') {
      throw new TypeError('Cada plugin debe definir command y handler.');
    }
    const declared = [plugin.command, ...(plugin.aliases || [])].map(token => String(token).toLowerCase());
    if (new Set(declared).size !== declared.length) {
      throw new Error(`Alias duplicado en el plugin ${plugin.id || plugin.command}.`);
    }
    if (this.plugins.includes(plugin)) throw new Error(`Plugin registrado dos veces: ${plugin.command}`);
    this.plugins.push(plugin);
    try {
      this.configure(this.store.get());
    } catch (error) {
      this.plugins.pop();
      throw error;
    }
    return plugin;
  }

  unregister(plugin) {
    const index = this.plugins.indexOf(plugin);
    if (index < 0) return false;
    this.plugins.splice(index, 1);
    this.configure(this.store.get());
    return true;
  }

  registerAll(plugins) {
    for (const plugin of plugins) this.register(plugin);
    return this;
  }

  clear() {
    this.plugins = [];
    this.commands = new Map();
  }

  assertConfig(config) {
    this.store.validate?.(config);
    this.build(config);
    return true;
  }

  configure(config = this.store.get()) {
    const commands = this.build(config);
    this.commands = commands;
    return this;
  }

  build(config) {
    const commands = new Map();
    const add = (token, plugin) => {
      const normalized = String(token).toLowerCase();
      const previous = commands.get(normalized);
      if (previous && previous !== plugin) {
        throw new Error(`Conflicto de comando "${normalized}" entre ${previous.command} y ${plugin.command}.`);
      }
      commands.set(normalized, plugin);
    };

    const prefix = config.prefixes[0];
    for (const plugin of this.plugins) {
      const names = new Set([
        prefixedName(prefix, plugin.command),
        ...(plugin.aliases || []).map(alias => prefixedName(prefix, alias)),
      ]);
      for (const token of names) add(token, plugin);
      for (const alias of this.customAliases(plugin, config)) {
        if (oldPrefixUsed(alias)) throw new TypeError(`El alias "${alias}" no puede usar un prefijo alternativo.`);
        add(prefixedName(prefix, alias), plugin);
      }
    }

    return commands;
  }

  /** Como canonicalCommand, pero también entiende los alias que añadió el propietario. */
  canonical(plugin, token) {
    const bare = commandName(token);
    if (plugin && isSuite(plugin)) {
      const aliases = this.store.get().aliases || {};
      const target = [plugin.command, ...(plugin.aliases || [])].map(commandName).find(name => aliases[name]?.includes(bare));
      if (target) return canonicalCommand(plugin, target);
    }
    return canonicalCommand(plugin, token);
  }

  customAliases(plugin, config = this.store.get()) {
    const keys = new Set([commandPluginKey(plugin), ...(isSuite(plugin) ? [plugin.command, ...(plugin.aliases || [])].map(commandName) : [])]);
    return [...keys].flatMap(key => config.aliases?.[key] || []);
  }

  /** Clave de config.aliases donde se guardan los alias de un comando. */
  aliasKey(plugin, token) { return isSuite(plugin) ? canonicalCommand(plugin, token) : commandPluginKey(plugin); }

  /** Un alias de #kick llega al plugin de grupos como #kick; si no, el plugin no sabría qué se pidió. */
  expandBody(plugin, body) {
    const token = String(body || '').trim().split(/\s+/, 1)[0];
    if (!plugin || !isSuite(plugin) || [plugin.command, ...(plugin.aliases || [])].some(item => commandName(item) === commandName(token))) return body;
    return String(body).replace(/^\s*\S+/u, () => `#${this.canonical(plugin, token)}`);
  }

  resolve(token) {
    return this.commands.get(String(token || '').toLowerCase()) || null;
  }

  resolveWithPrefix(token, prefixOverride = null, extraAliases = null) {
    const raw = String(token || '').trim().toLowerCase();
    if (!raw) return null;
    const globalPrefix = (this.store.get().prefixes?.[0] || '#').toLowerCase();
    const activePrefix = String(prefixOverride || globalPrefix).toLowerCase();
    if (activePrefix === globalPrefix) {
      const direct = this.resolve(raw);
      if (direct) return direct;
      if (extraAliases && raw.startsWith(globalPrefix)) {
        const bare = raw.slice(globalPrefix.length);
        const mapped = extraAliases[bare];
        if (mapped) return this.findPlugin(mapped);
      }
      return null;
    }
    if (raw === `${globalPrefix}purga`) {
      return this.resolve(raw);
    }
    if (!raw.startsWith(activePrefix)) return null;
    const bare = raw.slice(activePrefix.length);
    if (!bare || bare === 'purga') return null;
    const mapped = extraAliases?.[bare];
    if (mapped) return this.findPlugin(mapped);
    return this.resolve(`${globalPrefix}${bare}`);
  }

  resolveBody(body) {
    return this.resolve(String(body || '').trim().split(/\s+/, 1)[0]);
  }

  findPlugin(name) {
    const target = commandName(name);
    return this.plugins.find(plugin =>
      commandPluginKey(plugin).toLowerCase() === target
      || commandName(plugin.command) === target
      || [plugin.command, ...(plugin.aliases || [])].some(token => commandName(token) === target),
    ) || null;
  }

  /** Los textos de ayuda se escriben con #; se muestran con el prefijo que de verdad funciona en el chat. */
  localize(text, prefix = this.store.get().prefixes?.[0]) {
    if (!prefix || prefix === '#') return String(text);
    return String(text).replace(/(^|[\s`*_~("'“])#([\p{L}\p{N}][\p{L}\p{N}+:_-]*)/gu, (whole, before, name) => (
      this.findPlugin(name) ? `${before}${prefix}${name}` : whole
    ));
  }

  entries() {
    return [...this.commands.entries()];
  }
}

const commandRegistry = new CommandRegistry();

module.exports = { CommandRegistry, commandRegistry, commandName, commandPluginKey, canonicalCommand };
