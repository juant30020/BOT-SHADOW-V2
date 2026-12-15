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
      const custom = config.aliases?.[commandPluginKey(plugin)] || [];
      for (const alias of custom) {
        if (oldPrefixUsed(alias)) throw new TypeError(`El alias "${alias}" no puede usar un prefijo alternativo.`);
        add(prefixedName(prefix, alias), plugin);
      }
    }

    return commands;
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
    const target = String(name || '').toLowerCase();
    return this.plugins.find(plugin =>
      commandPluginKey(plugin).toLowerCase() === target
      || commandName(plugin.command) === target
      || [plugin.command, ...(plugin.aliases || [])].some(token => commandName(token) === target),
    ) || null;
  }

  entries() {
    return [...this.commands.entries()];
  }
}

const commandRegistry = new CommandRegistry();

module.exports = { CommandRegistry, commandRegistry, commandName, commandPluginKey };
