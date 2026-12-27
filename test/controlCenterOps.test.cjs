'use strict';

// Rutas y servicios nuevos del panel: conexión, segundo factor, túnel, respaldos, moderación.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { startControlCenter } = require('../control-center');
const { codeAt, newSecret, verifyCode } = require('../control-center/totp');
const { qrPath } = require('../control-center/qr');
const { createTunnelService } = require('../control-center/tunnel');
const { createTelemetryService } = require('../control-center/telemetry');
const { ControlCenterDB } = require('../control-center/db');
const { redactSensitive } = require('../control-center/security');
const { createPolicyEngine } = require('../control-center/policyEngine');
const { createBackupService } = require('../services/backupService');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const { createNotificationCenter } = require('../notifications/service');
const { GroupDataStore, groupDataStore } = require('../services/groupDataStore');
const { identity } = require('../services/identity');
const { installGroupCache } = require('../utils/groupCache');

const PASS = 'PanelDePruebas#2026';
const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-ops-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function panel(t, { controls = {}, getSession } = {}) {
  const root = tmp(t);
  const previous = process.env.SHADOW_PANEL_PASSWORD;
  process.env.SHADOW_PANEL_PASSWORD = PASS;
  t.after(() => { if (previous === undefined) delete process.env.SHADOW_PANEL_PASSWORD; else process.env.SHADOW_PANEL_PASSWORD = previous; });
  const store = createIntegrationStore(path.join(root, 'integration.json')); store.load();
  const registry = new CommandRegistry(store); loadPlugins(registry);
  const cc = await startControlCenter({
    dbFile: path.join(root, 'cc.sqlite'), bootstrapPasswordFile: path.join(root, '.pass'), port: 0, store, registry, controls, getSession,
    notificationCenter: createNotificationCenter({ file: path.join(root, 'n.json'), store }), telemetryIntervalMs: 60_000,
  });
  t.after(() => cc.stop());
  const base = `http://${cc.listening.host}:${cc.listening.port}`;
  const session = {};
  const login = async (extra = {}, headers = {}) => {
    const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ password: PASS, ...extra }) });
    const data = await res.json();
    if (res.ok) Object.assign(session, { cookie: res.headers.get('set-cookie').split(';')[0], csrf: data.csrfToken });
    return { status: res.status, data, cookie: res.headers.get('set-cookie') };
  };
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  return { cc, base, store, root, login, call };
}

test('conexión: muestra el QR real y las acciones peligrosas piden la contraseña', async t => {
  const calls = [];
  const { login, call } = await panel(t, { controls: {
    getConnection: () => ({ phase: 'qr', detail: 'Escanea', qr: '2@abc', linked: false }),
    reconnect: () => { calls.push('reconnect'); return { ok: true }; },
    requestPairing: async number => ({ code: `ABCD-${number.slice(-4)}` }),
    relink: () => calls.push('relink'), restart: () => calls.push('restart'), stop: () => calls.push('stop'),
  } });
  await login();
  const view = await call('GET', '/api/whatsapp');
  assert.equal(view.data.connection.phase, 'qr');
  assert.deepEqual(view.data.qr, qrPath('2@abc'));
  assert.equal(JSON.stringify(view.data).includes('2@abc'), false);
  assert.equal((await call('POST', '/api/whatsapp/reconnect')).data.ok, true);
  assert.equal((await call('POST', '/api/whatsapp/pair', { number: '573001112233' })).data.pairing, 'ABCD-2233');
  assert.equal((await call('POST', '/api/whatsapp/relink', { password: 'mala' })).status, 403);
  assert.equal((await call('POST', '/api/system/stop', {})).status, 403);
  assert.equal((await call('POST', '/api/whatsapp/relink', { password: PASS })).status, 200);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.deepEqual(calls, ['reconnect', 'relink']);
});

test('apagar un comando también apaga sus alias, sin arrastrar a otros comandos del mismo archivo', async t => {
  const { login, call, cc, store } = await panel(t);
  await login();
  store.update(cfg => { cfg.modules.ai = true; cfg.modules.groups = true; cfg.aliases.ai = ['bot']; });
  assert.equal((await call('PUT', '/api/commands/%23kick/aliases', { alias: 'sacar' })).data.key, 'kick');
  const decide = cmdToken => cc.policyEngine.evaluateMessage({ chatId: '1@s.whatsapp.net', isGroup: false, senderId: '1@s.whatsapp.net', key: {}, owner: false, cmdToken });
  await call('PUT', '/api/permissions/commands', { command: '#ai', allowed: false });
  for (const token of ['#ai', '#ia', '#bot']) assert.equal(decide(token).reason, 'command-denied', token);
  await call('PUT', '/api/permissions/commands', { command: '#ship', allowed: false });
  assert.equal(decide('#ship').reason, 'command-denied');
  assert.equal(decide('#kiss').allowed, true);
  const { items } = (await call('GET', '/api/commands')).data;
  const kick = items.find(item => item.command === '#kick');
  assert.deepEqual([kick.isPrimary, kick.customAliases], [true, ['sacar']]);
  assert.equal(items.find(item => item.command === '#ia').isPrimary, false);
  assert.equal(items.filter(item => item.isPrimary).length > 45, true);
});

test('el alias de un comando de grupo llega al plugin con el nombre que entiende', () => {
  const registry = new CommandRegistry({ get: () => ({ prefixes: ['!'], aliases: { kick: ['sacar'], ai: ['bot'] } }) });
  loadPlugins(registry);
  const plugin = registry.resolve('!sacar');
  assert.equal(registry.expandBody(plugin, '!sacar @uno ya'), '#kick @uno ya');
  assert.equal(registry.expandBody(plugin, '!kick @uno'), '!kick @uno');
  assert.equal(registry.expandBody(registry.resolve('!bot'), '!bot hola'), '!bot hola');
});

test('el QR y los documentos largos llegan completos al panel', async t => {
  const long = `2@${'aB3/'.repeat(60)}`;
  const { login, call } = await panel(t, { controls: { getConnection: () => ({ phase: 'qr', qr: long, linked: false }) } });
  await login();
  const { qr } = (await call('GET', '/api/whatsapp')).data;
  assert.equal(qr.path.length > 3000, true);
  assert.deepEqual(qr, qrPath(long));
  const text = `${'línea de personalidad\n'.repeat(500)}token: ejemplo que el dueño escribió\nfin`;
  assert.equal((await call('PUT', '/api/ai/document', { name: 'soul', text })).status, 200);
  assert.equal((await call('GET', '/api/ai')).data.documents.soul, text);
});

test('sin el bot en marcha las acciones lo dicen en vez de fingir', async t => {
  const { login, call } = await panel(t);
  await login();
  const result = await call('POST', '/api/system/restart');
  assert.equal(result.status, 409);
  assert.match(result.data.error, /solo está disponible/);
});

test('segundo factor: alta, código de un solo uso, recuperación y secreto fuera de la API', async t => {
  const { cc, login, call } = await panel(t);
  await login();
  const begin = await call('POST', '/api/security/2fa/begin', { password: PASS });
  const secret = begin.data.manual.replace(/ /g, '');
  const step = Math.floor(Date.now() / 30_000);
  const confirm = await call('POST', '/api/security/2fa/confirm', { code: codeAt(secret, step) });
  assert.equal(confirm.data.recovery.length, 8);
  const missing = await login();
  assert.equal(missing.status, 401);
  assert.equal(missing.data.needsCode, true);
  assert.equal((await login({ code: codeAt(secret, step) })).status, 401, 'un código usado no vale otra vez');
  assert.equal((await login({ code: codeAt(secret, step + 1) })).status, 200);
  assert.equal((await login({ code: confirm.data.recovery[0] })).status, 200);
  assert.equal((await login({ code: confirm.data.recovery[0] })).status, 401);
  assert.equal(JSON.stringify((await call('GET', '/api/settings')).data).includes(secret), false);
  assert.equal(JSON.stringify((await call('GET', '/api/config/export')).data).includes(secret), false);
  cc.auth.disableTotp();
  assert.equal(verifyCode(newSecret(), 'abc'), null);
});

test('una petición con cabeceras de Cloudflare no engaña al panel y exige contraseña propia', async t => {
  const { login, cc } = await panel(t);
  const forged = { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-proto': 'https' };
  const refused = await login({}, forged);
  assert.equal(refused.status, 403);
  assert.match(refused.data.error, /Antes de publicar el panel/);
  cc.auth.setPassword(PASS);
  const ok = await login({}, forged);
  assert.equal(ok.status, 200);
  assert.match(ok.cookie, /Secure/);
  assert.equal(cc.auth.listSessions()[0].ip.includes('203.0.113.9'), false, 'la IP declarada no cuenta sin túnel activo');
});

test('sesiones: se listan y se pueden cerrar desde otra sesión', async t => {
  const { login, call, base } = await panel(t);
  const first = await login();
  await login();
  const list = (await call('GET', '/api/security')).data.sessions;
  assert.equal(list.length, 2);
  const other = list.find(item => !item.current);
  assert.equal((await call('POST', '/api/security/session/revoke', { id: other.id })).status, 200);
  assert.equal((await fetch(`${base}/api/dashboard`, { headers: { cookie: first.cookie.split(';')[0] } })).status, 401);
});

test('personas: une teléfono y LID, y recuerda los nombres de grupos sin conexión', async t => {
  const { cc, store, login, call } = await panel(t);
  identity.learn({ jid: '573009990001@s.whatsapp.net', lid: '88800011@lid', pushName: 'Laura' });
  cc.db.upsertContact({ jid: '88800011@lid', lid: '88800011', groupJid: '555@g.us' });
  cc.db.upsertContact({ jid: '573009990001@s.whatsapp.net', phone: '573009990001' });
  await groupDataStore.syncGroup('555@g.us', { subject: 'Amigos', participants: [{ id: '88800011@lid', admin: 'admin' }] });
  store.update(cfg => { cfg.settings.allowedGroups = ['555@g.us']; });
  await login();
  const people = (await call('GET', '/api/contacts')).data;
  assert.deepEqual([people.total, people.items[0].name, people.items[0].messageCount], [1, 'Laura', 2]);
  assert.equal((await call('GET', '/api/groups')).data.items[0].name, 'Amigos');
  const members = (await call('GET', '/api/group-members?group=555%40g.us')).data.items;
  assert.deepEqual([members[0].name, members[0].admin], ['Laura', 'admin']);

  assert.equal((await call('POST', '/api/moderation/silence', { group: '555@g.us', target: '88800011@lid', minutes: 10 })).status, 200);
  let group = (await call('GET', '/api/moderation')).data.groups[0];
  assert.deepEqual([group.rules.length, group.rules[0].target.name, group.rules[0].actor.name], [1, 'Laura', 'Panel']);
  assert.equal((await groupDataStore.activeModerationRules('555@g.us', '573009990001@s.whatsapp.net', 'silence')).length, 1);
  assert.equal((await call('POST', '/api/moderation/revoke', { group: '555@g.us', id: group.rules[0].id })).data.revoked, 1);
  for (const reporter of ['1', '2', '3']) await groupDataStore.createReport('555@g.us', '88800011@lid', `57300888000${reporter}@s.whatsapp.net`, 'spam');
  group = (await call('GET', '/api/moderation')).data.groups[0];
  assert.deepEqual([group.reports.length, group.rules.length], [3, 1]);
  await call('POST', '/api/moderation/report', { group: '555@g.us', id: group.reports[0].id, action: 'dismiss' });
  group = (await call('GET', '/api/moderation')).data.groups[0];
  assert.deepEqual([group.reports.length, group.rules.length, group.resolved.length], [2, 0, 1]);
});

test('ajustes del bot y alertas se validan, se guardan y llegan al bot', async t => {
  const { cc, store, login, call } = await panel(t);
  await login();
  assert.equal((await call('PATCH', '/api/settings/bot', { stickerSeconds: 99 })).status, 400);
  assert.equal((await call('PATCH', '/api/settings/bot', { stickerSeconds: 15, packName: 'Mi pack', rateLimit: true })).status, 200);
  assert.deepEqual([store.get().settings.stickerSeconds, store.get().settings.packName, store.get().settings.rateLimit], [15, 'Mi pack', true]);
  assert.equal((await call('PATCH', '/api/settings/alerts', { cpuPercent: 500 })).status, 400);
  await call('PATCH', '/api/settings/alerts', { cpuPercent: 70 });
  assert.equal(cc.db.getSetting('alerts').cpuPercent, 70);
  for (const url of ['/api/plugins', '/api/ai', '/api/databases', '/api/backups', '/api/tunnel', '/api/system', '/api/dashboard']) {
    assert.equal((await call('GET', url)).status, 200, url);
  }
});

test('túnel: publica la dirección, oculta las claves al proceso y reintenta sin bucle', async () => {
  const launches = [];
  const states = [];
  const tunnel = createTunnelService({
    env: { GROQ_API_KEY: 'secreta', PATH: process.env.PATH },
    execFileImpl: (file, args, options, done) => done(null, 'cloudflared version 2026.1.0'),
    spawnImpl: (file, args, options) => {
      const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill() {} });
      launches.push({ args, env: options.env, child });
      return child;
    },
    onChange: state => states.push(state.phase),
  });
  await tunnel.start({ port: 3737 });
  assert.deepEqual(launches[0].args, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:3737']);
  assert.equal(launches[0].env.GROQ_API_KEY, undefined);
  launches[0].child.stderr.emit('data', 'INF |  https://abc-def.trycloudflare.com  |\nINF Registered tunnel connection');
  assert.deepEqual([tunnel.status().phase, tunnel.status().url], ['online', 'https://abc-def.trycloudflare.com']);
  launches[0].child.emit('exit', 1);
  assert.equal(tunnel.status().phase, 'error');
  assert.equal(launches.length, 1, 'espera antes de reintentar');
  tunnel.stop();
  assert.equal(tunnel.status().phase, 'off');
  const missing = createTunnelService({ env: {}, execFileImpl: (f, a, o, done) => done(new Error('no')) });
  await assert.rejects(missing.start({ port: 1 }), /no está instalado/);
});

test('respaldos: copia, verifica, detecta daños y restaura con red de seguridad', async t => {
  const stateDir = tmp(t);
  const backupsDir = path.join(stateDir, 'backups');
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(stateDir, file)), { recursive: true }); fs.writeFileSync(path.join(stateDir, file), text); };
  write('.env', 'A=1'); write('data/x.json', '{"v":1}'); write('baileys_auth_info/creds.json', '{}'); write('index.js', 'codigo');
  const service = createBackupService({ stateDir, backupsDir });
  const made = await service.create();
  assert.equal(made.files, 3);
  assert.equal(fs.existsSync(path.join(backupsDir, made.name, 'index.js')), false);
  write('data/x.json', '{"v":2}'); write('baileys_auth_info/nueva.json', '{}');
  const result = await service.restore(made.name);
  assert.equal(fs.readFileSync(path.join(stateDir, 'data/x.json'), 'utf8'), '{"v":1}');
  assert.equal(fs.existsSync(path.join(stateDir, 'baileys_auth_info/nueva.json')), false);
  assert.equal(fs.readFileSync(path.join(backupsDir, result.safety, 'data/x.json'), 'utf8'), '{"v":2}');
  fs.writeFileSync(path.join(backupsDir, made.name, 'data/x.json'), 'roto');
  assert.deepEqual((await service.verify(made.name)).bad, ['data/x.json']);
  await assert.rejects(service.restore(made.name), /dañado/);
  await assert.rejects(service.remove('../data'), /no válido/);
});

test('alertas: una por causa y se cierran solas al desaparecer', async t => {
  const db = new ControlCenterDB(path.join(tmp(t), 'cc.sqlite'));
  await db.open();
  t.after(() => db.close());
  db.recordAlert({ rule: 'queue_backlog', message: 'vieja de otro arranque' });
  const telemetry = createTelemetryService(db);
  telemetry.systemSnapshot({ queuePending: 0 });
  assert.equal(db.listAlerts({ status: 'active' }).filter(item => item.rule === 'queue_backlog').length, 0);
  for (let i = 0; i < 5; i++) telemetry.systemSnapshot({ queuePending: 40 });
  assert.equal(db.listAlerts({ status: 'active' }).filter(item => item.rule === 'queue_backlog').length, 1);
  telemetry.systemSnapshot({ queuePending: 0 });
  assert.equal(db.listAlerts({ status: 'active' }).filter(item => item.rule === 'queue_backlog').length, 0);
});

test('permisos: las cifras de un LID nunca se confunden con el teléfono de un administrador', t => {
  const store = createIntegrationStore(path.join(tmp(t), 'i.json')); store.load();
  store.update(cfg => { cfg.botAdmins = ['573004440001']; });
  const registry = new CommandRegistry(store); loadPlugins(registry);
  const engine = createPolicyEngine({ store, registry, ownerCheck: () => false });
  const decide = (senderId, key) => engine.evaluateMessage({ chatId: 'g@g.us', isGroup: true, senderId, key, cmdToken: '#s' }).botAdmin;
  assert.equal(decide('573004440001@lid'), false);
  assert.equal(decide('99@lid', { participantAlt: '573004440001@s.whatsapp.net' }), true);
});

test('la redacción conserva contadores y estados pero oculta secretos', () => {
  assert.deepEqual(redactSensitive({ totalTokens: 5, apiKeyStatus: 'configurada', apiKey: 'gsk_1234567890', token: 'x' }),
    { totalTokens: 5, apiKeyStatus: 'configurada', apiKey: '[redacted]', token: '[redacted]' });
});

test('si el puerto está ocupado el panel abre en el siguiente', async t => {
  const blocker = http.createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => blocker.once('listening', resolve));
  t.after(() => blocker.close());
  const { port } = blocker.address();
  const root = tmp(t);
  const store = createIntegrationStore(path.join(root, 'i.json')); store.load();
  const registry = new CommandRegistry(store); loadPlugins(registry);
  const cc = await startControlCenter({
    dbFile: path.join(root, 'cc.sqlite'), bootstrapPasswordFile: path.join(root, '.pass'), port, store, registry,
    notificationCenter: createNotificationCenter({ file: path.join(root, 'n.json'), store }),
  });
  t.after(() => cc.stop());
  assert.notEqual(cc.listening.port, port);
  assert.equal((await fetch(`http://127.0.0.1:${cc.listening.port}/api/health`)).status, 200);
});

test('moderación y denuncias abren bases que aún no están en memoria, y ninguna consulta del panel falla', async t => {
  const jid = '120363900000000001@g.us';
  // Otra instancia escribe el archivo, como tras reiniciar el bot: la compartida no lo ha abierto.
  const before = new GroupDataStore();
  await before.syncGroup(jid, { subject: 'Grupo en disco', participants: [{ id: '573001110001@s.whatsapp.net' }] });
  await before.addWarning(jid, '573001110001@s.whatsapp.net', 'panel', 'Prueba');
  before.close();
  assert.equal(groupDataStore.groups.has(jid), false);
  const { login, call, store } = await panel(t);
  store.update(cfg => { cfg.settings.allowedGroups = [jid, '120363900000000002@g.us']; });
  await login();
  const { status, data } = await call('GET', '/api/moderation');
  assert.equal(status, 200);
  assert.equal(data.groups.find(group => group.jid === jid).warnings.length, 1);

  const sources = ['server.js', 'routes.js'].map(file => fs.readFileSync(path.join(__dirname, '..', 'control-center', file), 'utf8')).join('\n');
  const urls = [...new Set([...sources.matchAll(/'GET (\/api\/[\w/-]+)'/g), ...sources.matchAll(/method === 'GET' && pathname === '(\/api\/[\w/-]+)'/g)].map(match => match[1]))];
  assert.ok(urls.length > 20, `solo ${urls.length} consultas`);
  for (const url of urls) assert.ok((await call('GET', url)).status < 500, url);
});

test('grupos: los que el bot dejó no se listan y se pueden olvidar sin abrir el bot a todos', async t => {
  const [here, gone, other] = ['120363900000000011@g.us', '120363900000000012@g.us', '120363900000000013@g.us'];
  const sock = { ev: new EventEmitter(), user: { id: '573009990000:4@s.whatsapp.net', lid: '99001:4@lid' }, groupMetadata: async id => ({ id, participants: [] }),
    groupFetchAllParticipating: async () => ({ [here]: { id: here, subject: 'Vigente', participants: [] }, [other]: { id: other, subject: 'Otro', participants: [] } }) };
  installGroupCache(sock);
  const session = { connected: false, sock };
  const { login, call, store } = await panel(t, { getSession: () => session });
  store.update(cfg => { cfg.settings.allowedGroups = [gone]; cfg.groups.admin = gone; });
  await login();
  assert.ok((await call('GET', '/api/groups')).data.items.some(item => item.jid === gone), 'sin conexión no se puede descartar ninguno');
  assert.equal((await call('POST', '/api/group-forget', { jid: gone })).status, 409);

  session.connected = true;
  const { data } = await call('GET', '/api/groups');
  assert.deepEqual(data.items.map(item => item.jid).sort(), [here, other]);
  assert.deepEqual(data.former.map(item => item.jid), [gone]);
  assert.equal((await call('POST', '/api/group-forget', { jid: gone })).status, 409, 'es el único autorizado');
  await call('POST', '/api/permissions/allowed-groups', { jid: here });
  assert.equal((await call('POST', '/api/group-forget', { jid: here })).status, 409, 'el bot sigue ahí');
  assert.equal((await call('POST', '/api/group-forget', { jid: gone })).status, 200);
  assert.deepEqual(store.get().settings.allowedGroups, [here]);
  assert.equal(store.get().groups.admin, null);
  assert.deepEqual((await call('GET', '/api/groups')).data.former, []);

  sock.ev.emit('group-participants.update', { id: other, action: 'remove', participants: [{ id: '99001@lid' }] });
  assert.deepEqual((await call('GET', '/api/groups')).data.items.map(item => item.jid), [here]);
});

test('errores: lo que no se repite en un día se cierra solo', async t => {
  let clock = Date.now();
  const db = new ControlCenterDB(path.join(tmp(t), 'cc.sqlite'), { now: () => clock });
  await db.open();
  t.after(() => db.close());
  db.recordError({ fingerprint: 'viejo', correlationId: 'a', message: 'viejo' });
  clock += 25 * 3_600_000;
  db.recordError({ fingerprint: 'nuevo', correlationId: 'b', message: 'nuevo' });
  db.pruneOldRecords();
  assert.deepEqual(db.listErrors({ status: 'open' }).items.map(item => item.message), ['nuevo']);
});
