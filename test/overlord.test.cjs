'use strict';

// Regresiones de comandos, IA, descargas y LA PURGA corregidas en la auditoría.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { askAI, askAIDetailed, resetAiCircuit, fallbackProviders, aiHealth } = require('../services/aiProvider');
const { AiQuota } = require('../services/aiQuota');
const { createDownloadService } = require('../services/downloadService');
const { PurgaStore } = require('../purga/store');
const { PurgaService, DAY } = require('../purga/service');
const { identity } = require('../services/identity');
const { createGroupPlugin } = require('../plugins/groups');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const shadow = require('../plugins/shadow');

const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-overlord-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const answer = text => json({ choices: [{ message: { content: text } }], usage: { total_tokens: 12 } });
const ask = [{ role: 'system', content: 'reglas' }, { role: 'user', content: 'hola' }];

test('IA: si el modelo principal falla usa el de respaldo y después otro proveedor con clave propia', async () => {
  resetAiCircuit();
  const seen = [];
  const env = {
    AI_PROVIDER: 'groq', GROQ_API_KEY: 'k', GROQ_MODEL: 'retirado', GROQ_FALLBACK_MODELS: 'segundo',
    OPENAI_API_KEY: 'k2', OPENAI_MODEL: 'tercero', OPENAI_BASE_URL: 'https://otro.example.test/v1',
  };
  const fetchImpl = async (url, options) => {
    const { model } = JSON.parse(options.body);
    seen.push(`${new URL(url).host}:${model}:${options.headers.authorization}`);
    if (model === 'retirado') return json({ error: { code: 'model_decommissioned' } }, 400);
    if (model === 'segundo') return json({ error: { code: 'invalid_api_key' } }, 401);
    return answer('ok');
  };
  const result = await askAIDetailed(ask, { env, fetchImpl, sleep: async () => {} });
  assert.equal(result.text, 'ok');
  assert.equal(result.fallback, true);
  assert.deepEqual(seen, ['api.groq.com:retirado:Bearer k', 'api.groq.com:segundo:Bearer k', 'otro.example.test:tercero:Bearer k2']);
  await askAI(ask, { env, fetchImpl });
  assert.equal(seen.length, 4, 'no vuelve a insistir con los modelos en pausa');
  assert.ok(aiHealth().every(item => !JSON.stringify(item).includes('k2')));
});

test('IA: sin clave propia no se envía la conversación a terceros y "off" lo desactiva', () => {
  assert.deepEqual(fallbackProviders('groq', {}), []);
  assert.deepEqual(fallbackProviders('groq', { WAKAFY_API_KEY: 'x' }), ['wakafy']);
  assert.deepEqual(fallbackProviders('groq', { WAKAFY_API_KEY: 'x', AI_FALLBACK: 'off' }), []);
});

test('IA: respeta Retry-After corto, corta ante cuota y no entra en bucle', async () => {
  resetAiCircuit();
  const env = { AI_PROVIDER: 'groq', GROQ_API_KEY: 'k', GROQ_MODEL: 'm' };
  let calls = 0;
  const waits = [];
  const text = await askAI(ask, {
    env, sleep: async ms => waits.push(ms),
    fetchImpl: async () => (++calls === 1 ? json({ error: { code: 'rate_limit_exceeded' } }, 429, { 'retry-after': '2' }) : answer('listo')),
  });
  assert.equal(text, 'listo');
  assert.deepEqual(waits, [2250]);
  calls = 0;
  const quota = async () => { calls++; return json({ error: { code: 'rate_limit_exceeded', message: 'tokens per day (TPD)' } }, 429, { 'retry-after': '900' }); };
  await assert.rejects(askAI(ask, { env, fetchImpl: quota }), error => /cuota/.test(error.userMsg));
  await assert.rejects(askAI(ask, { env, fetchImpl: quota }), error => /Reintento disponible en \d+ min/.test(error.userMsg));
  assert.equal(calls, 1);
});

test('IA: una conversación demasiado larga se recorta sin perder las instrucciones', async () => {
  resetAiCircuit();
  const bodies = [];
  const long = [{ role: 'system', content: 'reglas' }, ...Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: `m${i}` }))];
  await askAI(long, {
    env: { AI_PROVIDER: 'groq', GROQ_API_KEY: 'k', GROQ_MODEL: 'm' },
    fetchImpl: async (url, options) => { bodies.push(JSON.parse(options.body)); return bodies.length === 1 ? json({ error: { message: 'Request too large' } }, 413) : answer('ok'); },
  });
  assert.equal(bodies[1].messages[0].content, 'reglas');
  assert.equal(bodies[1].messages.at(-1).content, 'm7');
  assert.ok(bodies[1].messages.length < bodies[0].messages.length && bodies[1].max_tokens < bodies[0].max_tokens);
});

test('IA: el límite diario por persona se guarda y no afecta al propietario', t => {
  const file = path.join(tmp(t), 'uso.json');
  const env = { AI_USER_DAILY_LIMIT: '2' };
  const quota = new AiQuota({ file, env });
  quota.record('ana', 10); quota.record('ana', 5);
  quota.close();
  const again = new AiQuota({ file, env });
  assert.match(again.check('ana'), /2 consultas/);
  assert.equal(again.check('ana', { exempt: true }), null);
  assert.equal(again.check('luis'), null);
  assert.equal(again.summary().days[0].tokens, 15);
  again.close();
});

test('descargas: un DNS que falla un instante no pierde la descarga y las redirecciones se validan', async () => {
  let lookups = 0;
  const lookup = async () => { if (++lookups === 1) throw Object.assign(new Error('x'), { code: 'EAI_AGAIN' }); return [{ address: '8.8.8.8' }]; };
  const seen = [];
  const service = createDownloadService({
    lookup,
    fetchImpl: async (url, options) => {
      seen.push([url.host, options.headers?.authorization || null]);
      if (url.host === 'a.example.test') return new Response(null, { status: 302, headers: { location: 'https://cdn.example.test/v' } });
      return new Response('datos', { status: 200 });
    },
  });
  const { buffer } = await service.fetchPublic('https://a.example.test/x', { headers: { authorization: 'Bearer secreto' } });
  assert.equal(buffer.toString(), 'datos');
  assert.deepEqual(seen, [['a.example.test', 'Bearer secreto'], ['cdn.example.test', null]]);
  const trap = createDownloadService({
    lookup: async host => [{ address: host === 'interno.example.test' ? '192.168.1.1' : '8.8.8.8' }],
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://interno.example.test/' } }),
  });
  await assert.rejects(trap.fetchPublic('https://a.example.test/x'), /no es público/);
});

test('descargas: YouTube usa el descargador local solo cuando el proveedor falla', async () => {
  const calls = [];
  const make = status => createDownloadService({
    env: {}, lookup: async () => [{ address: '8.8.8.8' }],
    fetchImpl: async () => new Response(status === 200 ? 'mp4' : 'x', { status, headers: { 'content-type': 'video/mp4' } }),
    youtubeFallback: async (url, format) => { calls.push([url, format]); return Buffer.from('local'); },
  });
  const link = 'https://youtu.be/abc123';
  assert.equal((await make(200).download('ytmp4', link))[0].buffer.toString(), 'mp4');
  assert.equal(calls.length, 0);
  assert.equal((await make(404).download('ytmp4', link))[0].buffer.toString(), 'local');
  assert.deepEqual(calls, [['https://www.youtube.com/watch?v=abc123', 'mp4']]);
});

async function round(t, participants) {
  const root = tmp(t);
  const state = { now: 1_000_000, fail: false, sent: [] };
  const sock = {
    async groupMetadata() { return { participants }; },
    async sendMessage(jid, content) { if (state.fail === true || state.fail === jid) throw new Error('sin red'); state.sent.push([jid, content.text]); return {}; },
  };
  const service = new PurgaService({ store: new PurgaStore(path.join(root, 'p.sqlite')), now: () => state.now });
  t.after(() => service.stop());
  await service.init();
  service.link('principal', 'principal@g.us'); service.link('admin', 'admin@g.us');
  return { state, sock, service, event: await service.start('1', sock) };
}

test('LA PURGA: funciona en grupos con LID y reconoce a la persona por su teléfono', async t => {
  const { state, sock, service, event } = await round(t, [
    { id: '77700011122@lid', phoneNumber: '573005550001@s.whatsapp.net' }, { id: '77700011133@lid' },
  ]);
  assert.equal(service.report(event).total, 2);
  const live = { key: { id: 'a', remoteJid: 'principal@g.us', participant: '573005550001@s.whatsapp.net' }, messageTimestamp: 1001, message: { conversation: 'x' } };
  state.now = 1_001_000;
  assert.equal(await service.observe(live, sock), true);
  await service.exclude('77700011133@lid');
  const report = service.report(event);
  assert.deepEqual([report.saved, report.inactive, report.excluded], [1, 0, 1]);
});

test('LA PURGA: el informe final se reintenta sin repetir lo ya entregado', async t => {
  const { state, service, event } = await round(t, [{ id: 'a@s.whatsapp.net' }]);
  state.sent.length = 0;
  state.now = event.started_at + DAY;
  state.fail = 'admin@g.us';
  await assert.rejects(service.finish(true), /se reintentará/);
  assert.ok(service.active(), 'la ronda sigue abierta hasta entregar el informe');
  state.fail = false;
  await service.finish(true);
  assert.equal(service.active(), null);
  assert.deepEqual(state.sent.map(item => item[0]), ['principal@g.us', 'admin@g.us']);
});

test('grupos: #add informa el rechazo real de WhatsApp y las respuestas usan el nombre', async t => {
  const store = createIntegrationStore(path.join(tmp(t), 'i.json')); store.load();
  store.update(config => { config.modules.groups = true; config.groupFeatures['g@g.us'] = { add: true, kick: true }; });
  identity.learn({ id: '573007770001@s.whatsapp.net', notify: 'Marta' });
  const plugin = createGroupPlugin({ store, groupAdminCheck: async () => true, botAdminCheck: async () => true, ownerCheck: () => false, notify() {} });
  const replies = [];
  const run = (body, status, mentionedJid = []) => plugin.handler(
    { key: { remoteJid: 'g@g.us', participant: '1@s.whatsapp.net' }, message: { extendedTextMessage: { text: body, contextInfo: { mentionedJid } } } },
    { user: { id: '9@s.whatsapp.net' }, groupParticipantsUpdate: async () => [{ status }], sendMessage: async () => ({}) },
    async text => replies.push(text), true, body, false,
  );
  await run('#add 573007770001', '403');
  await run('#kick @x', '200', ['573007770001@s.whatsapp.net']);
  assert.match(replies[0], /No se pudo añadir[\s\S]*Marta: su privacidad/);
  assert.match(replies[1], /Fuera del grupo[\s\S]*Marta/);
});

test('prefijo: los ejemplos se muestran con el prefijo que funciona en el chat', () => {
  const registry = new CommandRegistry();
  loadPlugins(registry);
  assert.equal(registry.localize('Usa `#menu` y #s+a, no #inventado', '!'), 'Usa `!menu` y !s+a, no #inventado');
  assert.equal(registry.localize('Usa `#menu`', '#'), 'Usa `#menu`');
});

test('#shadow estado muestra mediciones reales', async () => {
  shadow.setStatusProvider(() => ({ queued: 3, reconnects: 2 }));
  let text = '';
  await shadow.handler({ key: {} }, {}, async value => { text = value; }, false, '#shadow estado');
  shadow.setStatusProvider(null);
  assert.match(text, /Tareas en espera: 3/);
  assert.match(text, /Reconexiones a WhatsApp: 2/);
  assert.match(text, /Memoria en uso: \d+ MB/);
});

test('TikTok usa el descargador local si el proveedor falla y explica las galerías de fotos', async () => {
  const calls = [];
  const service = createDownloadService({
    env: {}, lookup: async () => [{ address: '8.8.8.8', family: 4 }],
    fetchImpl: async () => new Response('caído', { status: 500 }),
    youtubeFallback: async (url, format, options) => { calls.push([url, format, options.selector]); return Buffer.from('video'); },
  });
  const url = 'https://www.tiktok.com/@alguien/video/123';
  const [item] = await service.download('tiktok', url);
  assert.equal(item.buffer.toString(), 'video');
  assert.equal(calls[0][0], url);
  assert.doesNotMatch(calls[0][2], /height/);
  await assert.rejects(service.download('tiktok', 'https://www.tiktok.com/@alguien/photo/9'), /galería de fotos/);
  assert.equal(calls.length, 1);
});
