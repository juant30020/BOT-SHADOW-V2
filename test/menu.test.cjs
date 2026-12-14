'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry, commandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const { createMenuPlugin } = require('../plugins/menu');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-menu-'));
  const store = createIntegrationStore(path.join(directory, 'integration.json'));
  store.load();
  return { directory, store, clean: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

function registeredPlugin(command, aliases = [], ownerOnly = false) {
  return { command, aliases, ownerOnly, async handler() {} };
}

async function replyFor(menu, body, owner = false) {
  const replies = [];
  await menu.handler(
    { key: { remoteJid: 'private@s.whatsapp.net' } },
    {},
    async text => replies.push(text),
    false,
    body,
    owner,
  );
  return replies.at(-1);
}

test('menu derives commands and aliases from the active registry and hides owner commands', async t => {
  const env = fixture();
  t.after(env.clean);
  const registry = new CommandRegistry(env.store);
  registry.register(registeredPlugin('#fresh', ['.new']));
  registry.register(registeredPlugin('#secret', [], true));
  const menu = createMenuPlugin({ registry, store: env.store });

  const userMenu = await replyFor(menu, '#menu');
  assert.match(userMenu, /#fresh/);
  assert.match(userMenu, /\.new/);
  assert.doesNotMatch(userMenu, /#secret/);

  const ownerMenu = await replyFor(menu, '#menu', true);
  assert.match(ownerMenu, /#secret/);
});

test('menu supports command lookup, text search, and validated pagination', async t => {
  const env = fixture();
  t.after(env.clean);
  const registry = new CommandRegistry(env.store);
  for (let index = 0; index < 14; index++) {
    registry.register(registeredPlugin(`#item${index}`, [], false));
  }
  const menu = createMenuPlugin({ registry, store: env.store });

  assert.match(await replyFor(menu, '#menu buscar item13'), /#item13/);
  assert.match(await replyFor(menu, '#menu #item4'), /Uso:/);
  assert.match(await replyFor(menu, '#menu pagina 2'), /Página 2\/2/);
  assert.match(await replyFor(menu, '#menu pagina 0'), /Uso:/);
  assert.match(await replyFor(menu, '#menu pagina 3'), /página debe estar/i);
});

test('owner menu delegates to the same registry-generated help', async () => {
  loadPlugins(commandRegistry);
  const ownerPlugin = commandRegistry.resolve('#menu-owner');
  const replies = [];
  await ownerPlugin.handler(
    { key: { remoteJid: 'owner@s.whatsapp.net' } },
    {},
    async text => replies.push(text),
    false,
    '#menu-owner',
    true,
  );
  assert.match(replies[0], /SHADOW · Centro de comandos/);
  assert.match(replies.join('\n'), /#adminbot/);
  assert.match(replies.join('\n'), /\d+ comandos visibles/);
});
