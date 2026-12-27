'use strict';

const PLUGIN_MODULES = [
  'stickers',
  'toimg',
  'tomp4',
  'namesticker',
  'recortar',
  'owner',
  'menu',
  'shadow',
  'social',
  'purga',
  'modules',
  'adminControl',
  'ai',
  'downloads',
  'hd',
  'groups',
];

const health = new Map();

function defaultLoad(name) {
  return require(`../plugins/${name}`);
}

/**
 * Carga cada módulo por separado. Un archivo con errores queda fuera y anotado en
 * pluginHealth(), pero el resto del bot arranca con normalidad.
 */
function loadPlugins(registry, { load = defaultLoad, modules = PLUGIN_MODULES, onError = null } = {}) {
  registry.clear();
  health.clear();
  let purgaPlugin = null;
  let groupPlugin = null;
  const failures = [];

  for (const name of modules) {
    const startedAt = Date.now();
    const registered = [];
    try {
      const module = load(name);
      const loaded = name === 'menu' && typeof module.createMenuPlugin === 'function'
        ? module.createMenuPlugin({ registry })
        : module;
      const plugins = Array.isArray(loaded?.plugins) ? loaded.plugins : [loaded];
      for (const plugin of plugins) {
        if (!plugin || typeof plugin.handler !== 'function') {
          throw new TypeError(`El módulo ${name} exportó un plugin sin handler.`);
        }
      }
      for (const plugin of plugins) {
        registry.register(plugin);
        registered.push(plugin);
      }
      if (name === 'purga') purgaPlugin = plugins.at(-1);
      if (name === 'groups') groupPlugin = plugins.at(-1);
      health.set(name, {
        name, module: plugins[0]?.module || null, ok: true, error: null, loadMs: Date.now() - startedAt,
        commands: plugins.map(plugin => plugin.command),
      });
    } catch (error) {
      // Nada a medias: si falló el tercer comando de un módulo, se retiran los dos primeros.
      for (const plugin of registered) registry.unregister?.(plugin);
      const detail = String(error?.stack || error).split('\n').slice(0, 4).join('\n').slice(0, 800);
      health.set(name, { name, module: null, ok: false, error: String(error?.message || error).slice(0, 300), detail, loadMs: Date.now() - startedAt, commands: [] });
      failures.push({ name, error });
      onError?.(name, error);
    }
  }

  return { purgaPlugin, groupPlugin, plugins: [...registry.plugins], failures };
}

module.exports = { PLUGIN_MODULES, loadPlugins, pluginHealth: () => [...health.values()] };
