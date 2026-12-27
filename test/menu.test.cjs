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
  registry.register(registeredPlugin('#fresh', ['#new']));
  registry.register(registeredPlugin('#secret', [], true));
  const menu = createMenuPlugin({ registry, store: env.store });

  const userMenu = await replyFor(menu, '#menu');
  assert.match(userMenu, /#fresh/);
  assert.doesNotMatch(userMenu, /#new/, 'un alias no se repite como si fuera otro comando');
  assert.match(await replyFor(menu, '#menu #fresh'), /También: `#new`/);
  assert.doesNotMatch(userMenu, /#secret/);

  const ownerMenu = await replyFor(menu, '#menu', true);
  assert.match(ownerMenu, /#secret/);
});

test('menu omits the shadow command even from owner listings and searches', async t => {
  const env = fixture();
  t.after(env.clean);
  const registry = new CommandRegistry(env.store);
  registry.register({ ...registeredPlugin('#shadow', [], true), id: 'shadow' });
  const menu = createMenuPlugin({ registry, store: env.store });

  assert.doesNotMatch(await replyFor(menu, '#menu', true), /#shadow/);
  assert.match(await replyFor(menu, '#menu buscar shadow', true), /No encontré comandos/);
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
  assert.match(replies[0], /👑 Propietario/);
  assert.match(replies.join('\n'), /#adminbot/);
  assert.doesNotMatch(replies.join('\n'), /#play/, 'solo muestra los del propietario');
});

test('el menú completo cabe en un mensaje y no enseña a nadie comandos del propietario', async t => {
  const env = fixture();
  t.after(env.clean);
  const registry = new CommandRegistry(env.store);
  loadPlugins(registry);
  const menu = createMenuPlugin({ registry, store: env.store });
  const owner = await replyFor(menu, '#menu', true);
  assert.ok(owner.length < 3800, `mide ${owner.length}`);
  const user = await replyFor(menu, '#menu');
  assert.doesNotMatch(user, /forzarpareja|adminbot|revincular/);
  assert.match(await replyFor(menu, '#menu forzarpareja'), /No disponible|no encontrado/);
  assert.match(await replyFor(menu, '#menu prefijo'), /Comando no encontrado/);
  assert.match(await replyFor(menu, '#menu descargas', true), /`#play <canción>`[\s\S]*`#tiktok <enlace>`/);
  assert.match(await replyFor(menu, '#menu s+a', true), /con sonido/);
});

test('la reacción sigue al icono del diálogo y no castiga a una respuesta normal de la IA', () => {
  const { dialog, isFailureReply } = require('../core/dialogService');
  for (const make of [dialog.error, dialog.warn, dialog.denied]) assert.equal(isFailureReply(make('Título', 'x')), true);
  assert.equal(isFailureReply(dialog.usage('Cómo', [['#x']])), true);
  assert.equal(isFailureReply(dialog.ok('No hay problema')), false);
  assert.equal(isFailureReply(dialog.info('Sin cambios')), false);
  assert.equal(isFailureReply('No hay una sola respuesta: depende.', { titledOnly: true }), false);
  assert.equal(isFailureReply('No se pudo guardar'), true);
  assert.equal(isFailureReply('[ FALLA CONTROLADA ]\n\nYa hay una ronda.'), true);
  assert.equal(isFailureReply('[ RONDA CANCELADA ]'), false);
});

test('version lee VERSION.md y acepta el alias escrito como verision', async t => {
  const env = fixture();
  t.after(env.clean);
  const menu = createMenuPlugin({ registry: new CommandRegistry(env.store), store: env.store });
  assert.match(await replyFor(menu, '#version'), /SHADOW v\d/);
  assert.equal(await replyFor(menu, '#verision'), fs.readFileSync(path.join(__dirname, '..', 'VERSION.md'), 'utf8').trim());
});
