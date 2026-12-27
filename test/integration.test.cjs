'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { canUseModule, getGroupRole } = require('../core/accessControl');
const { createNotificationCenter, redact } = require('../notifications/service');
const { createModulePlugin } = require('../plugins/modules');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-integration-'));
  return { root, file: path.join(root, 'integration.json'), clean: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function plugin(id, command, aliases = []) {
  return { id, command, aliases, handler() {} };
}

test('recupera JSON corrupto conservando una copia', t => {
  const env = fixture();
  t.after(env.clean);
  fs.writeFileSync(env.file, '{corrupto', 'utf8');
  const store = createIntegrationStore(env.file);
  assert.deepEqual(store.load().prefixes, ['#']);
  const backups = fs.readdirSync(env.root).filter(name => name.includes('.corrupt-'));
  assert.equal(backups.length, 1);
});

test('migra settings.json sin borrar la configuración anterior', t => {
  const env = fixture();
  t.after(env.clean);
  const legacy = path.join(env.root, 'settings.json');
  fs.writeFileSync(legacy, JSON.stringify({
    groups: false,
    private: true,
    rateLimit: true,
    allowedGroups: ['old@g.us'],
    packName: 'Migrado',
  }));
  const store = createIntegrationStore(env.file);
  store.load();
  assert.equal(store.get().settings.groups, false);
  assert.equal(store.get().settings.rateLimit, true);
  assert.deepEqual(store.get().settings.allowedGroups, ['old@g.us']);
  assert.equal(store.get().settings.packName, 'Migrado');
  assert.equal(fs.existsSync(legacy), true);
  assert.equal(fs.existsSync(env.file), true);
  assert.ok(fs.readdirSync(env.root).some(name => name.startsWith('settings.json.migrated-')));
});

test('el redactor cubre bearer tokens, API keys, cookies y credenciales en URLs', () => {
  const safe = redact('Authorization: Bearer auth-secret; api_key=key-secret https://example.test/?access_token=query-secret&token=other-secret');
  for (const secret of ['auth-secret', 'key-secret', 'query-secret', 'other-secret']) {
    assert.doesNotMatch(safe, new RegExp(secret));
  }
  assert.doesNotMatch(redact('cookie: sid=cookie-secret; session=another-secret'), /cookie-secret|another-secret/);
});

test('persistencia central conserva prefijos, alias, módulos y políticas', t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  store.update(config => {
    config.prefixes = ['#', '.', '!'];
    config.aliases.play = ['musica'];
    config.groups.primary = 'main@g.us';
    config.policies['main@g.us'] = { modules: ['stickers', 'downloads'] };
  });
  const reloaded = createIntegrationStore(env.file);
  reloaded.load();
  assert.equal(reloaded.get().providers.ai, 'groq');
  assert.equal(reloaded.get().providers.downloads, 'wakafy');
  assert.deepEqual(reloaded.get().prefixes, ['#']);
  assert.deepEqual(reloaded.get().aliases.play, ['musica']);
  assert.equal(reloaded.get().groups.primary, 'main@g.us');
  assert.deepEqual(reloaded.get().policies['main@g.us'].modules, ['stickers', 'downloads']);
});

test('registro centraliza los comandos originales, prefijos dinámicos y alias configurables', t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  const registry = new CommandRegistry(store);
  registry.registerAll([
    plugin('sticker', '#s', ['#sticker']),
    plugin('play', '#play'),
  ]);
  assert.equal(registry.resolve('#s').id, 'sticker');
  assert.equal(registry.resolve('.s'), null);
  assert.equal(registry.resolve('.play'), null);
  const config = store.get();
  config.aliases.play = ['musica'];
  registry.configure(config);
  assert.equal(registry.resolve('#musica').id, 'play');
  const conflict = store.get();
  conflict.aliases.play = ['sticker'];
  assert.throws(() => registry.assertConfig(conflict), /Conflicto de comando/);
  assert.throws(() => registry.register(plugin('duplicate', '#duplicate', ['#duplicate'])), /Alias duplicado/);
});

test('comandos de propietario gestionan prefijos, alias, políticas y categorías', async t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  const registry = new CommandRegistry(store);
  registry.register(plugin('play', '#play'));
  registry.register(plugin('ai', '#ai'));
  const notificationCalls = [];
  const integration = createModulePlugin({
    store,
    registry,
    authorize: () => true,
    notificationCenter: { setSocket: sock => notificationCalls.push(sock) },
  });
  registry.register(integration);
  const replies = [];
  const reply = async text => replies.push(text);
  const message = { key: { remoteJid: 'main@g.us' } };

  await integration.handler(message, {}, reply, false, '#prefijo !');
  assert.equal(registry.resolve('!play').id, 'play');
  await integration.handler(message, {}, reply, false, '#alias play musica');
  assert.equal(registry.resolve('!musica').id, 'play');
  await integration.handler(message, {}, reply, false, '#alias play ai');
  assert.match(replies.at(-1), /Ya hay otro comando con ese nombre/);
  await integration.handler(message, {}, reply, true, '#modulo hd on');
  assert.equal(store.get().modules.hd, true);
  assert.ok(store.get().policies['main@g.us'].modules.includes('hd'));
  await integration.handler(message, {}, reply, false, '#modulo all off');
  assert.ok(Object.values(store.get().modules).every(value => value === false));
  await integration.handler(message, {}, reply, false, '#modulo all on');
  assert.ok(Object.values(store.get().modules).every(value => value === true));
  store.update(config => { config.notificationCategories.activity = true; });
  await integration.handler(message, { socket: true }, reply, true, '#grupo vincular admin');
  assert.equal(store.get().groups.admin, 'main@g.us');
  assert.equal(store.get().notificationCategories.activity, false);
  assert.deepEqual(notificationCalls, [{ socket: true }]);
  await integration.handler(message, {}, reply, false, '#notificacion security off');
  assert.equal(store.get().notificationCategories.security, false);
  await integration.handler(message, {}, reply, false, '#proveedor ia groq');
  assert.equal(store.get().providers.ai, 'groq');
  assert.equal(store.get().providers.downloads, 'wakafy');
  await integration.handler(message, {}, reply, false, '#proveedor descargas wakafy');
  assert.equal(store.get().providers.downloads, 'wakafy');
  assert.equal(store.get().providers.ai, 'groq');
  await integration.handler(message, {}, reply, false, '#proveedor ia listar');
  assert.match(replies.at(-1), /✅ `groq`/);
  assert.match(replies.at(-1), /`groq`[\s\S]*`wakafy`[\s\S]*`openai-compatible`/);
  assert.match(replies.at(-1), /Para comprobar si responde/);
  await integration.handler(message, {}, reply, false, '#proveedor ia wakafy');
  assert.equal(store.get().providers.ai, 'wakafy');
  assert.equal(store.get().providers.downloads, 'wakafy');
});

test('valida prefijos y rechaza configuraciones malformadas', t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  assert.throws(() => store.update(config => { config.prefixes = ['']; }), /prefijo/i);
  assert.throws(() => store.update(config => { config.groups.admin = 'not-a-group'; }), /Identificador de grupo/);
  assert.deepEqual(store.get().prefixes, ['#']);
});

test('las políticas restringen cada módulo según grupo, chat privado y rol', () => {
  const config = {
    modules: { downloads: true, ai: true, hd: false, groups: false },
    groups: { primary: 'main@g.us', admin: 'admin@g.us', purga: 'purga@g.us' },
    policies: { 'admin@g.us': { modules: ['stickers', 'reports', 'ai'] } },
    botAdmins: [],
  };
  assert.equal(getGroupRole('purga@g.us', config), 'purga');
  assert.equal(canUseModule({ module: 'downloads', chatId: 'main@g.us', isGroup: true }, config), true);
  assert.equal(canUseModule({ module: 'downloads', chatId: 'purga@g.us', isGroup: true }, config), false);
  assert.equal(canUseModule({ module: 'ai', chatId: 'admin@g.us', isGroup: true }, config), true);
  assert.equal(canUseModule({ module: 'hd', chatId: 'main@g.us', isGroup: true, owner: true }, config), true);
  assert.equal(canUseModule({ module: 'groups', chatId: 'admin@g.us', isGroup: true }, config), false);
  assert.equal(canUseModule({ module: 'ai', chatId: 'private@s.whatsapp.net', isGroup: false }, config), true);
});

test('las notificaciones persisten, agrupan duplicados, reintentan y redactan credenciales', async t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  store.update(config => {
    config.groups.admin = 'admin@g.us';
    config.identity.ownerNumber = '573999999999';
  });
  let now = 1000;
  const queueFile = path.join(env.root, 'notifications.json');
  const center = createNotificationCenter({ file: queueFile, clock: () => now, store });
  center.notify('errors', 'Fallo api_key=supersecret', { key: 'network-failure' });
  center.notify('errors', 'Fallo api_key=supersecret', { key: 'network-failure' });
  assert.equal(center.status().queued, 1);
  const sent = [];
  let shouldFail = true;
  center.setSocket({
    async sendMessage(jid, content) {
      if (shouldFail) throw new Error('red temporal');
      sent.push({ jid, text: content.text });
    },
  });
  await center.flush();
  assert.equal(center.status().queued, 1);
  assert.equal(JSON.parse(fs.readFileSync(queueFile, 'utf8')).queue[0].attempts, 1);
  now += 120_000;
  shouldFail = false;
  await center.flush();
  assert.equal(center.status().queued, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, '573999999999@s.whatsapp.net');
  assert.match(sent[0].text, /2 veces/);
  assert.doesNotMatch(sent[0].text, /supersecret/);
  assert.equal(center.history()[0].status, 'sent');
});

test('la cola de notificaciones recupera eventos pendientes tras recrear el servicio', async t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  store.update(config => { config.groups.admin = 'admin@g.us'; });
  const file = path.join(env.root, 'notifications.json');
  const beforeRestart = createNotificationCenter({ file, store });
  beforeRestart.notify('connection', 'Conexión restablecida.', { key: 'connection-restored' });

  const afterRestart = createNotificationCenter({ file, store });
  const sent = [];
  afterRestart.setSocket({
    async sendMessage(jid, content) { sent.push({ jid, text: content.text }); },
  });
  await afterRestart.flush();
  assert.equal(afterRestart.status().queued, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, 'admin@g.us');
  assert.match(sent[0].text, /Conexión restablecida/);
});

test('el resumen del grupo admin envía métricas diarias y añade el reporte semanal cuando corresponde', async t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  store.update(config => {
    config.groups.admin = 'admin@g.us';
    config.groups.primary = 'primary@g.us';
    config.notificationCategories.activity = true;
    config.activityNotificationsConfigured = true;
  });
  let now = 1_000;
  const summaries = [];
  const center = createNotificationCenter({
    file: path.join(env.root, 'notifications.json'),
    clock: () => now,
    store,
    dataStore: {
      async moderationSummary(groupJid, since) {
        summaries.push({ groupJid, since });
        return { recentReports: 2, recentWarnings: 1, openReports: 3, activeSilences: 1, activeBans: 2 };
      },
    },
  });
  const sent = [];
  center.setSocket({
    async sendMessage(jid, content) { sent.push({ jid, text: content.text }); },
  });
  now += 24 * 60 * 60 * 1000;
  await center.flushAdminDigest();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Últimas 24 h: 2 denuncias/);
  assert.match(sent[0].text, /Consejo:/);

  now += 6 * 24 * 60 * 60 * 1000;
  await center.flushAdminDigest();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Últimos 7 días: 2 denuncias/);
  assert.deepEqual(summaries.map(item => item.groupJid), ['primary@g.us', 'primary@g.us', 'primary@g.us']);
  center.setSocket(null);
});

test('la actividad acumulada se descarta sin enviarla al grupo admin', async t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  store.update(config => {
    config.groups.admin = 'admin@g.us';
    config.notificationCategories.activity = true;
  });
  const file = path.join(env.root, 'notifications.json');
  fs.writeFileSync(file, JSON.stringify({
    queue: [{
      id: 'old-activity',
      category: 'activity',
      text: 'Un comando fue ejecutado.',
      dedupeKey: 'old-activity',
      createdAt: 1,
      updatedAt: 1,
      attempts: 0,
      nextAt: 0,
      count: 1,
    }],
    history: [],
    lastSentAt: 0,
  }));
  const center = createNotificationCenter({ file, store });
  const sent = [];
  center.setSocket({ async sendMessage(jid, content) { sent.push({ jid, content }); } });
  assert.equal(store.get().notificationCategories.activity, false);
  await center.flush();
  assert.equal(sent.length, 0);
  assert.equal(center.status().queued, 0);
  assert.equal(center.history()[0].status, 'disabled');
  center.setSocket(null);
});

test('los avisos dicen desde qué grupo ocurrieron, por su nombre', async t => {
  const env = fixture();
  t.after(env.clean);
  const store = createIntegrationStore(env.file);
  store.load();
  store.update(config => { config.identity.ownerNumber = '573999999999'; });
  const center = createNotificationCenter({
    file: path.join(env.root, 'origins.json'),
    store,
    dataStore: { savedSubject: async jid => (jid === 'guardado@g.us' ? 'Nombre guardado' : null) },
  });
  center.notify('errors', 'Falló algo', { key: 'x', chatId: 'uno@g.us' });
  center.notify('errors', 'Falló algo', { key: 'x', chatId: 'guardado@g.us' });
  center.notify('errors', 'Falló algo', { key: 'x', chatId: 'uno@g.us' });
  const sent = [];
  center.setSocket({
    groupMetadata: async jid => {
      if (jid !== 'uno@g.us') throw new Error('WhatsApp no responde');
      return { id: jid, subject: 'Los del barrio' };
    },
    sendMessage: async (_jid, content) => { sent.push(content.text); },
  });
  await center.flush();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Desde:\* Los del barrio, Nombre guardado$/);
  assert.doesNotMatch(sent[0], /@g\.us/);
});

test('el nombre del grupo se sigue conociendo cuando caduca la copia de sus permisos', async t => {
  const { installGroupCache, cachedGroupMetadata, getCachedGroupMetadata, knownGroupName } = require('../utils/groupCache');
  const sock = { ev: { on() {} }, groupMetadata: async id => ({ id, subject: 'Los del barrio', participants: [{ id: '1@s.whatsapp.net' }] }) };
  installGroupCache(sock);
  await cachedGroupMetadata('uno@g.us', sock);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 6 * 60 * 1000);
  assert.equal(getCachedGroupMetadata('uno@g.us', sock), undefined);
  assert.equal(knownGroupName('uno@g.us', sock), 'Los del barrio');
});
