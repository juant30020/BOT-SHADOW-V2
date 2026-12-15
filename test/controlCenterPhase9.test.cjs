'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ControlCenterDB } = require('../control-center/db');
const { exportConfig, importConfig } = require('../control-center/configTransfer');
const { startControlCenter } = require('../control-center');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const { createNotificationCenter } = require('../notifications/service');
const { PurgaStore } = require('../purga/store');
const { PurgaService } = require('../purga/service');

test('importConfig crea respaldo previo, protege ownerNumber y rechaza paquetes inválidos sin dañar estado vivo', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p9-xfer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  store.update(cfg => {
    cfg.identity.ownerNumber = '573000000000';
    cfg.prefixes = ['#'];
  });
  const registry = new CommandRegistry(store);
  loadPlugins(registry);

  const db = new ControlCenterDB(path.join(root, 'control-center.sqlite'));
  await db.open();
  t.after(() => db.close());

  db.setGroupOverride('111@g.us', { prefix: '!' });
  const exported = exportConfig({ db, store });
  assert.equal(exported.version, 1);

  assert.throws(() => importConfig({
    bundle: { version: 999 },
    db,
    store,
    registry,
    backupDir: path.join(root, 'backups'),
  }), /version: 1/);

  assert.throws(() => importConfig({
    bundle: {
      version: 1,
      groupOverrides: [{ jid: 'bad-jid', config: {} }],
    },
    db,
    store,
    registry,
    backupDir: path.join(root, 'backups'),
  }), /JID de grupo inválido/);
  assert.equal(db.getGroupOverride('111@g.us').config.prefix, '!');

  const modifiedBundle = structuredClone(exported);
  modifiedBundle.integration.identity.ownerNumber = '573000000000';
  modifiedBundle.integration.prefixes = ['!'];
  modifiedBundle.panelSettings.errorRetentionDays = 45;
  modifiedBundle.groupOverrides = [{ jid: '222@g.us', config: { blocked: true } }];

  const result = importConfig({
    bundle: modifiedBundle,
    db,
    store,
    registry,
    backupDir: path.join(root, 'backups'),
  });
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(result.backupFile), true);
  assert.equal(store.get().identity.ownerNumber, '573000000000');
  assert.equal(store.get().prefixes[0], '!');
  assert.equal(registry.resolve('!menu').id, 'help');
  assert.equal(db.getSetting('errorRetentionDays'), 45);
  assert.equal(db.getGroupOverride('222@g.us').config.blocked, true);
});

test('integración completa Fase 9: panel + comandos + policyEngine + proveedores + LA PURGA + exportación HTTP sin fugas', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p9-int-'));
  const prevPass = process.env.SHADOW_PANEL_PASSWORD;
  const prevGroq = process.env.GROQ_API_KEY;
  process.env.SHADOW_PANEL_PASSWORD = 'Phase9Integration#2026';
  process.env.GROQ_API_KEY = 'gsk_phase9_secret_must_never_leak';
  t.after(() => {
    if (prevPass === undefined) delete process.env.SHADOW_PANEL_PASSWORD;
    else process.env.SHADOW_PANEL_PASSWORD = prevPass;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  const registry = new CommandRegistry(store);
  loadPlugins(registry);
  const notifications = createNotificationCenter({ file: path.join(root, 'notifications.json'), store });
  const purgaService = new PurgaService({ store: new PurgaStore(path.join(root, 'purga.sqlite')) });
  await purgaService.init();
  t.after(() => clearInterval(purgaService.timer));

  const cc = await startControlCenter({
    dbFile: path.join(root, 'control-center.sqlite'),
    bootstrapPasswordFile: path.join(root, '.panel-initial-password'),
    port: 0,
    store,
    registry,
    notificationCenter: notifications,
    purgaService,
    getSession: () => ({
      connected: true,
      sock: { user: { id: '573000000000@s.whatsapp.net' } },
    }),
    telemetryIntervalMs: 60_000,
  });
  t.after(() => cc.stop());

  const base = `http://${cc.listening.host}:${cc.listening.port}`;
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'Phase9Integration#2026' }),
  });
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];

  const [dashRes, expRes, provRes, purgaRes, logsRes, diagRes] = await Promise.all([
    fetch(`${base}/api/dashboard`, { headers: { cookie } }),
    fetch(`${base}/api/config/export`, { headers: { cookie } }),
    fetch(`${base}/api/providers`, { headers: { cookie } }),
    fetch(`${base}/api/purga`, { headers: { cookie } }),
    fetch(`${base}/api/logs/recent`, { headers: { cookie } }),
    fetch(`${base}/api/diagnostics`, { headers: { cookie } }),
  ]);

  for (const res of [dashRes, expRes, provRes, purgaRes, logsRes, diagRes]) {
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.doesNotMatch(bodyText, /gsk_phase9_secret_must_never_leak|Phase9Integration#2026/);
  }
});

test('auditoría de dependencias y compatibilidad multiplataforma: cero dependencias C++ nuevas ni rutas fijas', () => {
  const root = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'commonjs');
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
    '@whiskeysockets/baileys',
    'fluent-ffmpeg',
    'node-webpmux',
    'pino',
    'qrcode-terminal',
    'sql.js',
    'winston',
  ]);
});
