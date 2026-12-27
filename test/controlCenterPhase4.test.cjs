'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ControlCenterDB } = require('../control-center/db');
const { createPolicyEngine } = require('../control-center/policyEngine');
const { startControlCenter } = require('../control-center');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const { createNotificationCenter } = require('../notifications/service');
const { runWithAiContext, askAI } = require('../services/aiProvider');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p4-'));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  const registry = new CommandRegistry(store);
  loadPlugins(registry);
  const notifications = createNotificationCenter({ file: path.join(root, 'notifications.json'), store });
  return {
    root,
    dbFile: path.join(root, 'control-center.sqlite'),
    bootstrapPasswordFile: path.join(root, '.panel-initial-password'),
    store,
    registry,
    notifications,
    clean() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('policyEngine aplica prefijo, módulos, bloqueos y permisos por grupo de forma independiente', async t => {
  const env = fixture();
  t.after(() => env.clean());
  const db = new ControlCenterDB(env.dbFile);
  await db.open();
  t.after(() => db.close());

  const policy = createPolicyEngine({
    db,
    store: env.store,
    registry: env.registry,
    ownerCheck: (_key, sender) => sender.startsWith('573999000111'),
  });

  db.setGroupOverride('111@g.us', { prefix: '!', modules: { ai: true }, providers: { ai: 'wakafy' } });
  db.setGroupOverride('222@g.us', { blocked: true });

  const g1Bang = policy.evaluateMessage({
    chatId: '111@g.us', isGroup: true, senderId: '573001112233@s.whatsapp.net', cmdToken: '!ai', owner: false,
  });
  assert.equal(g1Bang.matched, true);
  assert.equal(g1Bang.allowed, true);
  assert.equal(g1Bang.effectivePrefix, '!');
  assert.equal(g1Bang.effectiveAiProvider, 'wakafy');

  const g1Hash = policy.evaluateMessage({
    chatId: '111@g.us', isGroup: true, senderId: '573001112233@s.whatsapp.net', cmdToken: '#ai', owner: false,
  });
  assert.equal(g1Hash.matched, false);

  const g1PurgaBang = policy.evaluateMessage({
    chatId: '111@g.us', isGroup: true, senderId: '573999000111@s.whatsapp.net', cmdToken: '!purga', owner: true,
  });
  assert.equal(g1PurgaBang.matched, false);

  const g3Normal = policy.evaluateMessage({
    chatId: '333@g.us', isGroup: true, senderId: '573001112233@s.whatsapp.net', cmdToken: '#ai', owner: false,
  });
  assert.equal(g3Normal.allowed, false);
  assert.equal(g3Normal.reason, 'module-disabled');

  env.store.update(config => {
    config.botAdmins = ['573001112233'];
    config.modules.ai = false;
  });
  const botAdminDisabled = policy.evaluateMessage({
    chatId: '333@g.us', isGroup: true, senderId: '573001112233@s.whatsapp.net', cmdToken: '#ai', owner: false,
  });
  assert.equal(botAdminDisabled.allowed, false);
  assert.equal(botAdminDisabled.reason, 'module-disabled');

  const ownerDisabled = policy.evaluateMessage({
    chatId: '333@g.us', isGroup: true, senderId: '573999000111@s.whatsapp.net', cmdToken: '#ai', owner: true,
  });
  assert.equal(ownerDisabled.allowed, true);

  env.store.update(config => { config.modules.ai = true; });
  const botAdminEnabled = policy.evaluateMessage({
    chatId: '333@g.us', isGroup: true, senderId: '573001112233@s.whatsapp.net', cmdToken: '#ai', owner: false,
  });
  assert.equal(botAdminEnabled.allowed, true);

  env.store.update(config => { config.botAdmins = []; });

  const g2Blocked = policy.evaluateMessage({
    chatId: '222@g.us', isGroup: true, senderId: '573001112233@s.whatsapp.net', cmdToken: '#s', owner: false,
  });
  assert.equal(g2Blocked.allowed, false);
  assert.equal(g2Blocked.reason, 'group-blocked');

  const g2Owner = policy.evaluateMessage({
    chatId: '222@g.us', isGroup: true, senderId: '573999000111@s.whatsapp.net', cmdToken: '#s', owner: true,
  });
  assert.equal(g2Owner.allowed, true);

  db.setUserPermission('573004445566@s.whatsapp.net', { role: 'user', blocked: true });
  const blockedUser = policy.evaluateMessage({
    chatId: '333@g.us', isGroup: true, senderId: '573004445566@s.whatsapp.net', cmdToken: '#s', owner: false,
  });
  assert.equal(blockedUser.allowed, false);
  assert.equal(blockedUser.reason, 'user-blocked');

  db.setCommandPermission('#s', '333@g.us', { allowed: true, allowedRoles: ['moderator'] });
  const deniedRole = policy.evaluateMessage({
    chatId: '333@g.us', isGroup: true, senderId: '573001112233@s.whatsapp.net', cmdToken: '#s', owner: false,
  });
  assert.equal(deniedRole.allowed, false);
  assert.equal(deniedRole.reason, 'command-role-denied');
});

test('runWithAiContext aisla el proveedor de IA por solicitud concurrente', async () => {
  const seenUrls = [];
  const mockFetch = async (url) => {
    seenUrls.push(String(url));
    return {
      ok: true,
      headers: { get: () => '200' },
      text: async () => JSON.stringify({
        choices: [{ message: { content: 'ok-groq' } }],
        text: 'ok-wakafy',
      }),
    };
  };
  const [r1, r2] = await Promise.all([
    runWithAiContext({ provider: 'groq' }, () => askAI([{ role: 'user', content: 'hola' }], {
      env: { AI_PROVIDER: 'wakafy', GROQ_API_KEY: 'test-key', GROQ_MODEL: 'test-model' },
      fetchImpl: mockFetch,
    })),
    runWithAiContext({ provider: 'wakafy' }, () => askAI([{ role: 'user', content: 'hola' }], {
      env: { AI_PROVIDER: 'groq', WAKAFY_API_KEY: 'waka-key' },
      fetchImpl: mockFetch,
    })),
  ]);
  assert.equal(r1, 'ok-groq');
  assert.equal(r2, 'ok-wakafy');
  assert.ok(seenUrls.some(u => u.includes('api.groq.com')));
  assert.ok(seenUrls.some(u => u.includes('api.wakafy.store')));
});

test('endpoints Fase 4 gestionan grupos, contactos sincronizados, botAdmins y allowedGroups', async t => {
  const env = fixture();
  const prevPass = process.env.SHADOW_PANEL_PASSWORD;
  process.env.SHADOW_PANEL_PASSWORD = 'Phase4Password#2026';
  t.after(() => {
    if (prevPass === undefined) delete process.env.SHADOW_PANEL_PASSWORD;
    else process.env.SHADOW_PANEL_PASSWORD = prevPass;
    env.clean();
  });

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
        user: { id: '573000000000@s.whatsapp.net' },
        async groupFetchAllParticipating() {
          return {
            '111@g.us': {
              id: '111@g.us',
              subject: 'Grupo Sync',
              participants: [{ id: '573001112233@s.whatsapp.net', admin: 'admin' }],
            },
          };
        },
        async groupMetadata(jid) {
          return {
            id: jid,
            subject: 'Grupo Sync',
            participants: [{ id: '573001112233@s.whatsapp.net', admin: 'admin' }],
          };
        },
        async profilePictureUrl() {
          return 'https://example.invalid/pic.jpg';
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
    body: JSON.stringify({ password: 'Phase4Password#2026' }),
  });
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await loginRes.json();

  await cc.bridge.syncDirectoryFromSocket();
  const contactsRes = await fetch(`${base}/api/contacts`, { headers: { cookie } });
  const contactsData = await contactsRes.json();
  assert.equal(contactsData.total, 1);
  assert.equal(contactsData.items[0].phone, '573001112233');

  const photoRes = await fetch(`${base}/api/contacts/573001112233%40s.whatsapp.net/photo`, { headers: { cookie } });
  assert.equal((await photoRes.json()).photoUrl, 'https://example.invalid/pic.jpg');

  const addAdmin = await fetch(`${base}/api/permissions/bot-admins`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ number: '573005556677' }),
  });
  assert.equal(addAdmin.status, 200);
  assert.ok((await addAdmin.json()).botAdmins.includes('573005556677'));

  const delAdmin = await fetch(`${base}/api/permissions/bot-admins/573005556677`, {
    method: 'DELETE',
    headers: { cookie, 'x-csrf-token': csrfToken },
  });
  assert.equal((await delAdmin.json()).botAdmins.includes('573005556677'), false);

  const allowGrp = await fetch(`${base}/api/permissions/allowed-groups`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ jid: '111@g.us' }),
  });
  assert.ok((await allowGrp.json()).allowedGroups.includes('111@g.us'));

  const resetGrp = await fetch(`${base}/api/groups/111%40g.us`, {
    method: 'DELETE',
    headers: { cookie, 'x-csrf-token': csrfToken },
  });
  assert.equal(resetGrp.status, 200);
});
