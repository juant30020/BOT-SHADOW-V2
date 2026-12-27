'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PurgaStore } = require('../purga/store');
const { PurgaService, DAY } = require('../purga/service');
const { MESSAGES } = require('../purga/messages');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purga-test-'));
  let now = 1_000_000;
  const sent = [];
  const sock = {
    async groupMetadata() { return { participants: [{ id: 'owner@s.whatsapp.net', admin: 'admin' }, { id: 'active@s.whatsapp.net' }, { id: 'silent@s.whatsapp.net' }] }; },
    async sendMessage(jid, content) { sent.push({ jid, text: content.text }); return { key: { id: String(sent.length) } }; },
  };
  const service = new PurgaService({ store: new PurgaStore(path.join(root, 'purga.sqlite')), now: () => now });
  return { root, service, sock, sent, get now() { return now; }, set now(value) { now = value; } };
}

function cleanup(env, ...services) {
  for (const service of new Set([env.service, ...services])) service.stop();
  fs.rmSync(env.root, { recursive: true, force: true });
}

function message(id, participant, timestamp, fromMe = false) {
  return { key: { id, remoteJid: 'principal@g.us', participant, fromMe }, messageTimestamp: Math.floor(timestamp / 1000), message: { conversation: 'presente' } };
}

test('cierra LA PURGA cancelando el guardado pendiente y conservando los cambios', async t => {
  const env = fixture();
  t.after(() => cleanup(env));
  await env.service.init();
  env.service.store.log(null, 'test-stop', 'guardado pendiente');
  assert.equal(env.service.store.dirty, true);
  env.service.stop();
  assert.equal(env.service.store.dirty, false);

  const reopened = new PurgaStore(path.join(env.root, 'purga.sqlite'));
  await reopened.open();
  assert.equal(reopened.one('SELECT detail FROM history WHERE action=?', ['test-stop']).detail, 'guardado pendiente');
  reopened.close();
});

test('congela participantes, registra actividad y excluye ingresos nuevos o duplicados', async (t) => {
  const env = fixture(); t.after(() => cleanup(env));
  await env.service.init(); env.service.link('principal', 'principal@g.us'); env.service.link('admin', 'admin@g.us');
  const event = await env.service.start('573208782835', env.sock);
  assert.equal(env.service.report(event).total, 3);
  assert.equal(await env.service.observe(message('a', 'active@s.whatsapp.net', env.now + 1000), env.sock), true);
  assert.equal(await env.service.observe(message('a', 'active@s.whatsapp.net', env.now + 1000), env.sock), false);
  assert.equal(await env.service.observe(message('new', 'new@s.whatsapp.net', env.now + 1000), env.sock), false);
  assert.equal(await env.service.observe(message('bot', 'owner@s.whatsapp.net', env.now + 1000, true), env.sock), false);
  const report = env.service.report(event);
  assert.equal(report.saved, 1); assert.equal(report.inactive, 2);
  await env.service.exclude('silent@s.whatsapp.net');
  assert.equal(env.service.report(event).excluded, 1);
});

test('envía cada aviso una sola vez y omite avisos atrasados sin acumulación', async (t) => {
  const env = fixture(); t.after(() => cleanup(env));
  await env.service.init(); env.service.link('principal', 'principal@g.us'); env.service.link('admin', 'admin@g.us');
  const event = await env.service.start('573208782835', env.sock); const base = env.sent.length;
  env.now = event.ends_at - 18 * 60 * 60 * 1000 + 1000; await env.service.tick(); await env.service.tick();
  assert.equal(env.sent.length, base + 1);
  env.now = event.ends_at - 5 * 60 * 1000; await env.service.tick();
  assert.equal(env.sent.length, base + 2);
  assert.equal(env.service.store.notice(event.id, '12h').status, 'omitted-late');
  await env.service.tick();
  assert.equal(env.sent.length, base + 2);
});

test('persiste la ronda, los periodos sin cobertura y la finalización', async (t) => {
  const env = fixture();
  await env.service.init(); env.service.link('principal', 'principal@g.us'); env.service.link('admin', 'admin@g.us');
  const event = await env.service.start('573208782835', env.sock);
  await env.service.disconnected(); env.now += 10 * 60 * 1000; await env.service.connected(env.sock);
  const restarted = new PurgaService({ store: new PurgaStore(path.join(env.root, 'purga.sqlite')), now: () => env.now });
  t.after(() => cleanup(env, restarted));
  await restarted.init(); await restarted.setSocket(env.sock);
  assert.equal(restarted.active().id, event.id); assert.equal(restarted.quality(event).gaps, 1);
  env.now = event.started_at + DAY; await restarted.finish(true);
  assert.equal(restarted.active(), null);
  assert.match(env.sent.at(-1).text, /SIN ACTIVIDAD REGISTRADA/);
});

test('genera reportes público y privado sin publicar listas en el público', async (t) => {
  const env = fixture(); t.after(() => cleanup(env));
  await env.service.init(); env.service.link('principal', 'principal@g.us'); env.service.link('admin', 'admin@g.us');
  const event = await env.service.start('573208782835', env.sock);
  await env.service.observe(message('a', 'active@s.whatsapp.net', env.now + 1000), env.sock);
  assert.match(env.service.publicReport(event), /Participantes: 3/);
  assert.doesNotMatch(env.service.publicReport(event), /active@s\.whatsapp\.net/);
  assert.match(env.service.privateReport(event), /estuvo conectado todo el tiempo/);
  assert.match(env.service.list(event, 'inactive'), /silent/);
});

test('incluye más de cuarenta mensajes originales', () => {
  const total = Object.values(MESSAGES).reduce((sum, messages) => sum + messages.length, 0);
  assert.ok(total >= 40);
});

test('los comandos exigen al único propietario y operan los dos grupos', async (t) => {
  const { createOwnerEvaluator } = require('../config/owner');
  const { createIntegrationStore } = require('../config/integration');
  const { createPurgaPlugin } = require('../plugins/purga');
  const env = fixture(); t.after(() => cleanup(env));
  const store = createIntegrationStore(path.join(env.root, 'integration.json'));
  store.load();
  const ownerGuard = createOwnerEvaluator({ env: '573208782835', saved: [], central: null, authDir: env.root });
  const plugin = createPurgaPlugin({ store, isOwnerCheck: ownerGuard.isOwnerMessage, initialService: env.service });
  const replies = [];
  const reply = async text => replies.push(text);
  const ownerMessage = (jid, extra = {}) => ({ key: { id: String(Math.random()), remoteJid: jid, participant: '573208782835@s.whatsapp.net', ...extra }, message: { conversation: '#purga' } });
  await plugin.handler(ownerMessage('principal@g.us'), env.sock, reply, true, '#purga vincular principal', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga vincular admin', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga grupos', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga estado', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga reporte publico', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga reporte privado', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga salvados', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga inactivos', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga lista', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga aviso publico', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga aviso privado', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga aviso texto Señal personalizada', true);
  const exclusion = ownerMessage('admin@g.us'); exclusion.message = { extendedTextMessage: { contextInfo: { mentionedJid: ['silent@s.whatsapp.net'] } } };
  await plugin.handler(exclusion, env.sock, reply, true, '#purga excluir @silent', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga historial', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga finalizar', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga finalizar confirmar', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '#purga cancelar', true);
  const outsider = { key: { id: 'outsider', remoteJid: 'admin@g.us', participant: '573000000000@s.whatsapp.net' }, message: { conversation: '#purga ayuda' } };
  await plugin.handler(outsider, env.sock, reply, true, '#purga ayuda', true);
  await plugin.handler(ownerMessage('admin@g.us'), env.sock, reply, true, '/purga ayuda', true);
  assert.ok(replies.some(text => /CONFIRMACIÓN REQUERIDA/.test(text)));
  assert.ok(replies.some(text => /solo acepta el prefijo global/i));
  assert.ok(replies.some(text => /Solo el propietario autorizado/.test(text)));
  assert.ok(env.sent.some(item => item.jid === 'principal@g.us'));
  assert.ok(env.sent.some(item => item.jid === 'admin@g.us'));
});
