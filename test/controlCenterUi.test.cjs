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

test('sirve la interfaz web completa con CSP estricta y bloquea rutas arbitrarias', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-ui-'));
  const prevPass = process.env.SHADOW_PANEL_PASSWORD;
  process.env.SHADOW_PANEL_PASSWORD = 'UiTestPassword#2026';
  t.after(() => {
    if (prevPass === undefined) delete process.env.SHADOW_PANEL_PASSWORD;
    else process.env.SHADOW_PANEL_PASSWORD = prevPass;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  const registry = new CommandRegistry(store);
  loadPlugins(registry);
  const notifications = createNotificationCenter({ file: path.join(root, 'notifications.json'), store });

  const cc = await startControlCenter({
    dbFile: path.join(root, 'control-center.sqlite'),
    bootstrapPasswordFile: path.join(root, '.panel-initial-password'),
    port: 0,
    store,
    registry,
    notificationCenter: notifications,
    telemetryIntervalMs: 60_000,
  });
  t.after(() => cc.stop());

  const base = `http://${cc.listening.host}:${cc.listening.port}`;

  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
  const html = await htmlRes.text();
  assert.match(html, /SHADOW CONTROL CENTER/);
  assert.match(html, /Dashboard/);
  assert.match(html, /LA PURGA y Wakaru/);

  const cssRes = await fetch(`${base}/styles.css`);
  assert.equal(cssRes.status, 200);
  assert.match(await cssRes.text(), /\[data-theme="light"\]/);

  const jsRes = await fetch(`${base}/app.js`);
  assert.equal(jsRes.status, 200);
  const js = await jsRes.text();
  assert.match(js, /WebSocket/);
  assert.match(js, /x-csrf-token/);

  const traversal = await fetch(`${base}/../.env`);
  assert.equal(traversal.status, 404);
});
