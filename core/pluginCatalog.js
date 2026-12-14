'use strict';

const PLUGIN_MODULES = [
  'stickers',
  'toimg',
  'tomp4',
  'namesticker',
  'recortar',
  'owner',
  'menu',
  'purga',
  'modules',
  'ai',
  'downloads',
  'hd',
  'groups',
];

function loadPlugins(registry) {
  registry.clear();
  let purgaPlugin = null;
  let groupPlugin = null;

  for (const name of PLUGIN_MODULES) {
    const module = require(`../plugins/${name}`);
    const loaded = name === 'menu' && typeof module.createMenuPlugin === 'function'
      ? module.createMenuPlugin({ registry })
      : module;
    const plugins = Array.isArray(loaded?.plugins) ? loaded.plugins : [loaded];
    for (const plugin of plugins) {
      if (!plugin || typeof plugin.handler !== 'function') {
        throw new TypeError(`El módulo ${name} exportó un plugin sin handler.`);
      }
      if (name === 'purga') purgaPlugin = plugin;
      if (name === 'groups') groupPlugin = plugin;
      registry.register(plugin);
    }
  }

  return { purgaPlugin, groupPlugin, plugins: [...registry.plugins] };
}

module.exports = { PLUGIN_MODULES, loadPlugins };
