'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { startControlCenter } = require('../control-center');
const { ControlCenterDB } = require('../control-center/db');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const { createNotificationCenter } = require('../notifications/service');

function fixture(initialPass) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-srv-'));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  const registry = new CommandRegistry(store);
  loadPlugins(registry);
  const notifications = createNotificationCenter({
    file: path.join(root, 'notifications.json'),
    store,
  });
  return {
    root,
    dbFile: path.join(root, 'control-center.sqlite'),
    bootstrapPasswordFile: path.join(root, '.panel-initial-password'),
    store,
    registry,
    notifications,
    initialPass,
    clean() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function connectWs({ host, port, cookie }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port }, () => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = [
        'GET /ws HTTP/1.1',
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        ...(cookie ? [`Cookie: ${cookie}`] : []),
        '\r\n',
      ].join('\r\n');
      socket.write(req);
    });
    let raw = Buffer.alloc(0);
    let handshakeDone = false;
    const messages = [];
    socket.on('data', chunk => {
      raw = Buffer.concat([raw, chunk]);
      if (!handshakeDone) {
        const idx = raw.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const head = raw.subarray(0, idx).toString('utf8');
        raw = raw.subarray(idx + 4);
        if (!head.startsWith('HTTP/1.1 101')) {
          socket.destroy();
          return reject(new Error(head.split('\r\n')[0]));
        }
        handshakeDone = true;
        resolve({ socket, messages });
      }
      while (raw.length >= 2) {
        const len = raw[1] & 0x7f;
        if (len >= 126 || raw.length < 2 + len) break;
        const payload = raw.subarray(2, 2 + len).toString('utf8');
        raw = raw.subarray(2 + len);
        try { messages.push(JSON.parse(payload)); } catch {}
      }
    });
    socket.on('error', reject);
  });
}

test('escucha por defecto en 127.0.0.1, exige autenticación/CSRF y aisla overrides por grupo', async t => {
  const prevPass = process.env.SHADOW_PANEL_PASSWORD;
  const prevGroq = process.env.GROQ_API_KEY;
  process.env.SHADOW_PANEL_PASSWORD = 'ControlCenter#2026';
  process.env.GROQ_API_KEY = 'gsk_test_secret_never_leak_12345';
  t.after(() => {
    if (prevPass === undefined) delete process.env.SHADOW_PANEL_PASSWORD;
    else process.env.SHADOW_PANEL_PASSWORD = prevPass;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
  });

  const env = fixture();
  t.after(() => env.clean());

  const cc = await startControlCenter({
    dbFile: env.dbFile,
    bootstrapPasswordFile: env.bootstrapPasswordFile,
    port: 0,
    store: env.store,
    registry: env.registry,
    notificationCenter: env.notifications,
    getSession: () => ({
      connected: true,
      sock: {
        user: { id: '573000000000:2@s.whatsapp.net' },
        async groupFetchAllParticipating() {
          return {
            '111@g.us': { id: '111@g.us', subject: 'Alpha', participants: [{ id: 'a@s.whatsapp.net', admin: 'admin' }] },
            '222@g.us': { id: '222@g.us', subject: 'Beta', participants: [{ id: 'b@s.whatsapp.net' }] },
          };
        },
      },
    }),
    getReconnectAttempts: () => 0,
    telemetryIntervalMs: 60_000,
  });
  t.after(() => cc.stop());

  assert.equal(cc.listening.host, '127.0.0.1');
  assert.equal(cc.db.getSetting('port'), 3737);
  assert.equal(cc.db.getSetting('lanEnabled'), false);

  const base = `http://${cc.listening.host}:${cc.listening.port}`;

  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  const healthJson = await health.json();
  assert.equal(healthJson.ok, true);

  for (const route of ['/api/dashboard', '/api/groups', '/api/errors', '/api/settings', '/api/permissions']) {
    const res = await fetch(`${base}${route}`);
    assert.equal(res.status, 401, route);
  }

  await assert.rejects(() => connectWs({ host: cc.listening.host, port: cc.listening.port }), /401/);

  const badLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'incorrecta' }),
  });
  assert.equal(badLogin.status, 401);

  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'ControlCenter#2026' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];
  const loginData = await loginRes.json();
  assert.ok(loginData.csrfToken);

  const noCsrf = await fetch(`${base}/api/groups/111%40g.us`, {
    method: 'PATCH',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ prefix: '!' }),
  });
  assert.equal(noCsrf.status, 403);

  const patchGroup = await fetch(`${base}/api/groups/111%40g.us`, {
    method: 'PATCH',
    headers: { cookie, 'x-csrf-token': loginData.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ prefix: '!', modules: { ai: true }, tools: { antilink: true } }),
  });
  assert.equal(patchGroup.status, 200);
  const g1Data = await patchGroup.json();
  assert.equal(g1Data.effective.prefix, '!');
  assert.equal(g1Data.effective.modules.ai, true);
  assert.equal(g1Data.effective.tools.antilink, true);

  const g2Res = await fetch(`${base}/api/groups/222%40g.us`, { headers: { cookie } });
  const g2Data = await g2Res.json();
  assert.equal(g2Data.effective.prefix, '#');
  assert.equal(g2Data.effective.modules.ai, false);
  assert.equal(g2Data.effective.tools.antilink, undefined);

  const cmdRes = await fetch(`${base}/api/commands`, { headers: { cookie } });
  const cmdData = await cmdRes.json();
  assert.equal(cmdData.items.length, 82);

  const settingsRes = await fetch(`${base}/api/settings`, { headers: { cookie } });
  const settingsText = await settingsRes.text();
  assert.doesNotMatch(settingsText, /gsk_test_secret_never_leak_12345/);

  const ws = await connectWs({ host: cc.listening.host, port: cc.listening.port, cookie });
  t.after(() => ws.socket.destroy());
  cc.bridge.recordCommandExecution({ command: '#menu', module: 'help', durationMs: 12, ok: true });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(ws.messages.some(m => m.type === 'connected'));
  assert.ok(ws.messages.some(m => m.type === 'activity' && m.data.command === '#menu'));

  const logoutRes = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': loginData.csrfToken },
  });
  assert.equal(logoutRes.status, 200);
  const afterLogout = await fetch(`${base}/api/dashboard`, { headers: { cookie } });
  assert.equal(afterLogout.status, 401);
});

test('bloquea habilitar LAN mientras no se haya cambiado la contraseña inicial generada', async t => {
  const prevPass = process.env.SHADOW_PANEL_PASSWORD;
  delete process.env.SHADOW_PANEL_PASSWORD;
  t.after(() => {
    if (prevPass !== undefined) process.env.SHADOW_PANEL_PASSWORD = prevPass;
  });

  const env = fixture();
  t.after(() => env.clean());

  const cc = await startControlCenter({
    dbFile: env.dbFile,
    bootstrapPasswordFile: env.bootstrapPasswordFile,
    port: 0,
    store: env.store,
    registry: env.registry,
    notificationCenter: env.notifications,
    telemetryIntervalMs: 60_000,
  });
  t.after(() => cc.stop());

  const initialPass = fs.readFileSync(env.bootstrapPasswordFile, 'utf8').trim();
  const base = `http://${cc.listening.host}:${cc.listening.port}`;
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: initialPass }),
  });
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];
  const { csrfToken, mustChange } = await loginRes.json();
  assert.equal(mustChange, true);

  const lanAttempt = await fetch(`${base}/api/settings`, {
    method: 'PATCH',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ lanEnabled: true }),
  });
  assert.equal(lanAttempt.status, 400);
});

test('sin certificado el panel nunca escucha fuera del equipo, aunque la base lo pida', async t => {
  const env = fixture();
  t.after(() => env.clean());
  const old = new ControlCenterDB(env.dbFile);
  await old.open();
  old.setSettings({ lanEnabled: true, host: '0.0.0.0' });
  old.close();
  const cc = await startControlCenter({
    dbFile: env.dbFile, bootstrapPasswordFile: env.bootstrapPasswordFile, port: 0, store: env.store,
    registry: env.registry, notificationCenter: env.notifications, telemetryIntervalMs: 60_000,
  });
  t.after(() => cc.stop());
  assert.equal(cc.listening.host, '127.0.0.1');
  assert.equal(cc.db.getSetting('lanEnabled'), false);
  for (const item of Object.values(os.networkInterfaces()).flat().filter(net => net.family === 'IPv4' && !net.internal)) {
    await assert.rejects(fetch(`http://${item.address}:${cc.listening.port}/`, { signal: AbortSignal.timeout(3000) }), item.address);
  }

  const base = `http://127.0.0.1:${cc.listening.port}`;
  const post = (url, body, headers = {}, method = 'POST') => fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const enter = async password => { const res = await post('/api/auth/login', { password }); return { cookie: res.headers.get('set-cookie').split(';')[0], 'x-csrf-token': (await res.json()).csrfToken }; };
  const initial = fs.readFileSync(env.bootstrapPasswordFile, 'utf8').trim();
  assert.equal((await post('/api/auth/password', { currentPassword: initial, newPassword: 'PanelDePruebas#2026' }, await enter(initial))).status, 200);
  const session = await enter('PanelDePruebas#2026');
  assert.equal((await post('/api/settings', { lanEnabled: true }, session, 'PATCH')).status, 409);
  assert.equal((await post('/api/config/import', { version: 1, panelSettings: { lanEnabled: true } }, session)).status, 200);
  assert.equal(cc.db.getSetting('lanEnabled'), false);
  for (const url of ['/api/settings', '/api/dashboard', '/api/security', '/api/whatsapp', '/api/backups', '/api/errors']) assert.equal((await fetch(base + url)).status, 401, url);
});
