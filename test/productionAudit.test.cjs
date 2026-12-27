'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIntegrationStore } = require('../config/integration');
const { createControlCenterBridge } = require('../control-center/bridge');
const { createControlCenterServer } = require('../control-center/server');
const { ControlCenterDB } = require('../control-center/db');
const { createAuthService } = require('../control-center/auth');

test('sincroniza configuración entre store, runtime, panel y WhatsApp', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-production-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  store.update(config => { config.identity.ownerNumber = '573001112233'; });
  const sent = [];
  const bridge = createControlCenterBridge({
    store,
    db: {},
    telemetry: {},
    errorCenter: {},
    registry: { plugins: [] },
    notificationCenter: { status: () => ({}) },
  });
  bridge.attachRuntime({
    getSession: () => ({
      connected: true,
      sock: { sendMessage: async (jid, message) => sent.push({ jid, message }) },
    }),
  });
  const operation = new Promise(resolve => bridge.events.once('operation', resolve));
  const detach = bridge.attachConfigSync();
  t.after(detach);

  store.update(config => { config.modules.ai = false; }, { source: 'panel' });
  const event = await operation;
  assert.equal(store.get().modules.ai, false);
  assert.equal(event.kind, 'config');
  assert.equal(event.source, 'panel');
  assert.equal(sent[0].jid, '573001112233@s.whatsapp.net');
});

test('los módulos persisten apagados después de recrear el runtime', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-production-modules-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'integration.json');
  const first = createIntegrationStore(file);
  first.load();
  const modules = Object.keys(first.get().modules);
  first.update(config => modules.forEach(module => { config.modules[module] = false; }), { source: 'audit' });
  const restarted = createIntegrationStore(file);
  restarted.load();
  for (const module of modules) assert.equal(restarted.get().modules[module], false, module);
});

test('HTTPS exigido falla cerrado y las cookies seguras se marcan en producción', async t => {
  assert.throws(() => createControlCenterServer({
    db: { getAllSettings: () => ({}) },
    auth: {},
    requireHttps: true,
  }), /exige certificado TLS/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-production-cookie-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = new ControlCenterDB(path.join(root, 'control-center.sqlite'));
  await db.open();
  t.after(() => db.close());
  const auth = createAuthService(db, {
    env: { SHADOW_PANEL_PASSWORD: 'UnaClaveSegura#2026', SHADOW_PANEL_REQUIRE_HTTPS: '1' },
    bootstrapPasswordFile: path.join(root, 'initial-password'),
  });
  auth.ensureInitialized();
  const login = auth.login({ password: 'UnaClaveSegura#2026' });
  assert.match(login.cookie, /Secure/);
  assert.match(auth.clearCookieHeader, /Secure/);
});
