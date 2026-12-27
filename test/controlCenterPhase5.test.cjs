'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startControlCenter } = require('../control-center');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const { createNotificationCenter } = require('../notifications/service');
const { PurgaStore } = require('../purga/store');
const { PurgaService } = require('../purga/service');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p5-'));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  const registry = new CommandRegistry(store);
  loadPlugins(registry);
  const notifications = createNotificationCenter({ file: path.join(root, 'notifications.json'), store });
  const purgaService = new PurgaService({ store: new PurgaStore(path.join(root, 'purga.sqlite')) });
  return {
    root,
    dbFile: path.join(root, 'control-center.sqlite'),
    bootstrapPasswordFile: path.join(root, '.panel-initial-password'),
    store,
    registry,
    notifications,
    purgaService,
    clean() {
      purgaService.stop();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('administra los comandos reales, alias sin conflictos, prefijo global, LA PURGA y Wakaru', async t => {
  const env = fixture();
  const prevPass = process.env.SHADOW_PANEL_PASSWORD;
  process.env.SHADOW_PANEL_PASSWORD = 'Phase5Password#2026';
  t.after(() => {
    if (prevPass === undefined) delete process.env.SHADOW_PANEL_PASSWORD;
    else process.env.SHADOW_PANEL_PASSWORD = prevPass;
    env.clean();
  });

  await env.purgaService.init();
  const sent = [];
  const cc = await startControlCenter({
    dbFile: env.dbFile,
    bootstrapPasswordFile: env.bootstrapPasswordFile,
    port: 0,
    store: env.store,
    registry: env.registry,
    notificationCenter: env.notifications,
    purgaService: env.purgaService,
    getSession: () => ({
      connected: true,
      sock: {
        user: { id: '573000000000@s.whatsapp.net' },
        async groupMetadata() {
          return {
            participants: [
              { id: '573000000000@s.whatsapp.net', admin: 'admin' },
              { id: '573001112233@s.whatsapp.net' },
            ],
          };
        },
        async sendMessage(jid, content) {
          sent.push({ jid, text: content.text });
          return { key: { id: String(sent.length) } };
        },
      },
    }),
    telemetryIntervalMs: 60_000,
  });
  t.after(() => cc.stop());

  const base = `http://${cc.listening.host}:${cc.listening.port}`;
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'Phase5Password#2026' }),
  });
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await loginRes.json();

  const cmds = await (await fetch(`${base}/api/commands`, { headers: { cookie } })).json();
  assert.equal(cmds.items.length, 82);
  assert.ok(cmds.items.some(i => i.command === '#s' && i.description));

  const addAlias = await fetch(`${base}/api/commands/play/aliases`, {
    method: 'PUT',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ alias: 'cancion' }),
  });
  assert.equal(addAlias.status, 200);
  assert.equal(env.registry.resolve('#cancion').id, 'play');

  const conflictAlias = await fetch(`${base}/api/commands/play/aliases`, {
    method: 'PUT',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ alias: 'menu' }),
  });
  assert.equal(conflictAlias.status, 409);

  const resetAlias = await fetch(`${base}/api/commands/play/aliases`, {
    method: 'DELETE',
    headers: { cookie, 'x-csrf-token': csrfToken },
  });
  assert.equal(resetAlias.status, 200);
  assert.equal(env.registry.resolve('#cancion'), null);

  const prefixRes = await fetch(`${base}/api/settings/prefix`, {
    method: 'PATCH',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ prefix: '!' }),
  });
  assert.equal(prefixRes.status, 200);
  assert.equal(env.registry.resolve('!s').command, '#s');

  const notifToggle = await fetch(`${base}/api/notifications/categories/downloads`, {
    method: 'PATCH',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal((await notifToggle.json()).notifications.downloads, false);

  await fetch(`${base}/api/purga/link`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'principal', jid: '111@g.us' }),
  });
  await fetch(`${base}/api/purga/link`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'admin', jid: '222@g.us' }),
  });
  const startPurga = await fetch(`${base}/api/purga/start`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(startPurga.status, 200);
  const startData = await startPurga.json();
  assert.equal(startData.summary.active.total, 2);

  const cancelPurga = await fetch(`${base}/api/purga/cancel`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(cancelPurga.status, 200);
  assert.equal((await cancelPurga.json()).summary.active, null);

  const wakaru = await (await fetch(`${base}/api/wakaru`, { headers: { cookie } })).json();
  assert.ok(wakaru.items.some(i => i.name === 'eval' && i.status === 'BLOQUEADO'));
  assert.ok(wakaru.notImplemented.some(i => i.name === 'afk' && i.status === 'NO IMPLEMENTADO'));
});
