'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { askAI, AIProviderError } = require('../services/aiProvider');
const { loadMemory, saveMemory, memoryKey, groupMemory, saveGroupNote, extractMemoryNote, isMemoryQuery, formatMemoryReply, parseShadowAction, executeOwnerAction } = require('../plugins/ai');

test('la memoria de IA persiste separada por conversación y usuario', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-ai-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'memory.json');
  const first = memoryKey('group@g.us', 'user-1');
  const second = memoryKey('group@g.us', 'user-2');
  saveMemory({
    [first]: [{ role: 'user', content: 'pregunta privada' }],
    [second]: [{ role: 'user', content: 'otra conversación' }],
  }, file);
  assert.deepEqual(loadMemory(file), {
    [first]: [{ role: 'user', content: 'pregunta privada' }],
    [second]: [{ role: 'user', content: 'otra conversación' }],
  });
  assert.notEqual(first, second);
});

test('proveedor OpenAI-compatible envía solo mensajes y usa Bearer de variable de entorno', async () => {
  let request;
  const answer = await askAI([
    { role: 'system', content: 'safe' },
    { role: 'user', content: 'hello' },
  ], {
    env: {
      AI_PROVIDER: 'openai-compatible',
      OPENAI_BASE_URL: 'https://llm.example.test/v1',
      OPENAI_API_KEY: 'test-secret',
      OPENAI_MODEL: 'test-model',
    },
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(JSON.stringify({ choices: [{ message: { content: 'respuesta de prueba' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(answer, 'respuesta de prueba');
  assert.equal(request.url, 'https://llm.example.test/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer test-secret');
  assert.deepEqual(JSON.parse(request.options.body).messages[1], { role: 'user', content: 'hello' });
  assert.equal(request.options.redirect, 'error');
});

test('rechaza URL HTTP, respuestas inválidas, errores HTTP y consultas demasiado grandes', async () => {
  await assert.rejects(() => askAI([], {
    env: { AI_PROVIDER: 'openai-compatible', OPENAI_BASE_URL: 'http://example.test' },
  }), AIProviderError);
  await assert.rejects(() => askAI([], {
    env: { AI_PROVIDER: 'openai-compatible' },
    fetchImpl: async () => new Response('not json', { status: 200 }),
  }), /JSON inválida/);
  await assert.rejects(() => askAI([], {
    env: { AI_PROVIDER: 'openai-compatible' },
    fetchImpl: async () => new Response('denied', { status: 429 }),
  }), /HTTP 429/);
  await assert.rejects(() => askAI([{ role: 'user', content: 'x'.repeat(300_000) }], {
    env: { AI_PROVIDER: 'openai-compatible' },
  }), /límite de tamaño/);
});

test('Groq usa su propia URL, clave Bearer y modelo configurado', async () => {
  let request;
  const answer = await askAI([
    { role: 'system', content: 'safe' },
    { role: 'user', content: 'hola' },
  ], {
    env: {
      AI_PROVIDER: 'groq',
      GROQ_BASE_URL: 'https://api.groq.com/openai/v1',
      GROQ_API_KEY: 'groq-test-secret',
      GROQ_MODEL: 'tested-chat-model',
      WAKAFY_API_KEY: 'wakafy-must-not-be-used',
      OPENAI_API_KEY: 'openai-must-not-be-used',
    },
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'respuesta Groq' } }],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(answer, 'respuesta Groq');
  assert.equal(request.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer groq-test-secret');
  assert.equal(JSON.parse(request.options.body).model, 'tested-chat-model');
  assert.deepEqual(JSON.parse(request.options.body).messages, [
    { role: 'system', content: 'safe' },
    { role: 'user', content: 'hola' },
  ]);
  assert.doesNotMatch(JSON.stringify(request.options), /wakafy-must-not-be-used|openai-must-not-be-used/);
});

test('Groq exige clave y modelo propios y procesa contenido estructurado compatible', async () => {
  await assert.rejects(() => askAI([{ role: 'user', content: 'hola' }], {
    env: { AI_PROVIDER: 'groq' },
  }), /Falta GROQ_API_KEY/);
  await assert.rejects(() => askAI([{ role: 'user', content: 'hola' }], {
    env: { AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-key' },
  }), /Falta GROQ_MODEL/);

  const answer = await askAI([{ role: 'user', content: 'hola' }], {
    env: { AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-key', GROQ_MODEL: 'structured-model' },
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: [
        { type: 'text', text: 'parte uno' },
        { type: 'text', text: 'parte dos' },
      ] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(answer, 'parte uno\nparte dos');
});

test('Wakafy usa la clave pública compartida y admite clave personal', async () => {
  let publicRequest;
  const publicAnswer = await askAI([{ role: 'user', content: 'hola' }], {
    env: { AI_PROVIDER: 'wakafy' },
    fetchImpl: async (url, options) => {
      publicRequest = { url: String(url), options };
      return new Response(JSON.stringify({ text: 'respuesta pública' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(publicAnswer, 'respuesta pública');
  assert.equal(publicRequest.url, 'https://api.wakafy.store/v1/ext/salsabytes/gpt-6');
  assert.equal(publicRequest.options.headers.authorization, 'Bearer @waka:alpha');

  let personalRequest;
  await askAI([{ role: 'user', content: 'hola' }], {
    env: { AI_PROVIDER: 'wakafy', WAKAFY_BASE: 'https://legacy.example.test', WAKAFY_BASE_URL: 'https://official.example.test', WAKAFY_API_KEY: 'personal-key' },
    fetchImpl: async (url, options) => {
      personalRequest = { url: String(url), options };
      return new Response(JSON.stringify({ text: 'respuesta personal' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(personalRequest.url, 'https://official.example.test/v1/ext/salsabytes/gpt-6');
  assert.equal(personalRequest.options.headers.authorization, 'Bearer personal-key');
});

test('la memoria Markdown conserva notas por grupo y las acciones de IA son seguras', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-ai-md-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'memory.md');
  saveGroupNote('group@g.us', 'Regla: solo stickers', file);
  assert.match(groupMemory('group@g.us', file), /solo stickers/);
  assert.equal(groupMemory('other@g.us', file), '');
  const parsed = parseShadowAction('Hecho [[SHADOW_ACTION]]{"type":"module","name":"ai","enabled":false}[[/SHADOW_ACTION]]');
  assert.equal(parsed.action.name, 'ai');
  assert.equal(parsed.text, 'Hecho');
  const updates = [];
  const store = { update(mutator, meta) { const config = { modules: { ai: true, downloads: true, hd: true, groups: true }, groupFeatures: {} }; mutator(config); updates.push({ config, meta }); } };
  assert.equal(executeOwnerAction(parsed.action, { owner: true, store }), true);
  assert.equal(updates[0].config.modules.ai, false);
  assert.equal(executeOwnerAction(parsed.action, { owner: false, store }), false);
});

test('reconoce solicitudes naturales para recordar y las conserva como nota', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-ai-memory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'memory.md');
  for (const phrase of ['recuerda que usar stickers', 'recuerde: revisar permisos', 'recuérdame guardar el nombre']) {
    const note = extractMemoryNote(phrase);
    assert.ok(note);
    saveGroupNote('group@g.us', note, file);
  }
  const memory = groupMemory('group@g.us', file);
  assert.match(memory, /usar stickers/);
  assert.match(memory, /revisar permisos/);
  assert.match(memory, /guardar el nombre/);
});

test('consulta la memoria guardada y muestra el historial propio sin inventar datos', () => {
  for (const phrase of ['¿qué recuerdas?', 'que hay en la memoria del grupo', 'muéstrame la memoria', 'dime que tienes en memoria']) {
    assert.equal(isMemoryQuery(phrase), true, phrase);
  }
  assert.equal(isMemoryQuery('explícame cómo funciona la memoria'), false);
  assert.match(formatMemoryReply('- El grupo prefiere stickers', [
    { role: 'user', content: 'Usamos stickers' },
    { role: 'assistant', content: 'Lo recordaré en este chat.' },
  ]), /Notas guardadas[\s\S]*Conversación reciente[\s\S]*Usamos stickers/);
  assert.match(formatMemoryReply('', []), /No hay notas ni conversación reciente/);
});
