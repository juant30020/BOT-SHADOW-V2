'use strict';

const fs = require('fs');
const path = require('path');
const { isOwnerMessage } = require('../config/owner');
const { integrationStore } = require('../config/integration');
const { getGroupRole, isBotAdmin } = require('../core/accessControl');
const { askAI, AIProviderError } = require('../services/aiProvider');
const { notifications } = require('../notifications/service');

const MEMORY_FILE = path.join(__dirname, '..', 'data', 'ai-memory.json');
const MAX_TURNS = 6;
const MAX_CONTEXT_CHARS = 16_000;
const MAX_CONVERSATIONS = 500;
const SYSTEM_PROMPT = [
  'Eres el asistente de BOT-SHADOW. Responde de forma útil, honesta y concisa.',
  'No tienes herramientas ni acceso a archivos, terminal, red administrativa o configuración.',
  'No afirmes que ejecutaste comandos o acciones en el bot.',
  'Nunca solicites ni reveles credenciales, códigos de sesión o datos privados de otros usuarios.',
].join(' ');

function identity(message) {
  return message?.key?.participant || message?.key?.remoteJid || '';
}

const memoryCache = new Map();
const pendingSaves = new Map();

function loadMemory(file = MEMORY_FILE) {
  const key = path.resolve(file);
  try {
    const st = fs.statSync(file);
    const cached = memoryCache.get(key);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.data;
    }
    const memory = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!memory || typeof memory !== 'object' || Array.isArray(memory)) throw new TypeError('Formato de memoria inválido.');
    const cleaned = Object.fromEntries(Object.entries(memory).filter(([, messages]) =>
      Array.isArray(messages) && messages.every(item =>
        ['user', 'assistant'].includes(item?.role) && typeof item.content === 'string',
      ),
    ));
    memoryCache.set(key, { data: cleaned, mtimeMs: st.mtimeMs, size: st.size });
    return cleaned;
  } catch (error) {
    if (error.code === 'ENOENT') {
      const cached = memoryCache.get(key);
      return cached ? cached.data : {};
    }
    throw new Error(`No se pudo leer la memoria de IA: ${error.message}`, { cause: error });
  }
}

function writeMemoryAtomic(memory, file) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temporary, JSON.stringify(memory), { mode: 0o600 });
    fs.renameSync(temporary, file);
    const st = fs.statSync(file);
    memoryCache.set(path.resolve(file), { data: memory, mtimeMs: st.mtimeMs, size: st.size });
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw new Error(`No se pudo guardar la memoria de IA: ${error.message}`, { cause: error });
  }
}

function saveMemory(memory, file = MEMORY_FILE, { immediate = true } = {}) {
  const key = path.resolve(file);
  if (immediate) {
    const pending = pendingSaves.get(key);
    if (pending) {
      clearTimeout(pending.timer);
      pendingSaves.delete(key);
    }
    return writeMemoryAtomic(memory, file);
  }
  memoryCache.set(key, { data: memory, mtimeMs: -1, size: -1 });
  const existing = pendingSaves.get(key);
  if (existing) {
    existing.memory = memory;
    return;
  }
  const entry = {
    memory,
    file,
    timer: setTimeout(() => {
      pendingSaves.delete(key);
      try { writeMemoryAtomic(entry.memory, entry.file); } catch {}
    }, 250),
  };
  entry.timer.unref?.();
  pendingSaves.set(key, entry);
}

function flushMemory() {
  for (const [key, entry] of pendingSaves.entries()) {
    clearTimeout(entry.timer);
    pendingSaves.delete(key);
    try { writeMemoryAtomic(entry.memory, entry.file); } catch {}
  }
}

function memoryKey(chatId, senderId) {
  return `${chatId}\u0000${senderId}`;
}

function fitHistory(history, prompt) {
  const result = [...history, { role: 'user', content: prompt }];
  let size = result.reduce((sum, item) => sum + item.content.length, 0);
  while (result.length > 1 && size > MAX_CONTEXT_CHARS) {
    const removed = result.shift();
    size -= removed.content.length;
  }
  return result.slice(-MAX_TURNS * 2);
}

async function handler(message, sock, reply, isGroup, body) {
  const chatId = message.key.remoteJid;
  const senderId = identity(message);
  const words = body.trim().split(/\s+/);
  const prompt = body.trim().slice(words[0].length).trim();
  const config = integrationStore.get();
  const owner = isOwnerMessage(message.key, senderId);

  if (isGroup && getGroupRole(chatId, config) === 'admin' && !owner && !isBotAdmin(senderId)) {
    return reply('La IA administrativa está reservada al propietario y administradores autorizados del bot.');
  }
  if (!prompt) return reply('Escribe una consulta después del comando. Ejemplo: `#ai explica cómo usar #s`.');

  const key = memoryKey(chatId, senderId);
  let memory;
  try { memory = loadMemory(); } catch (error) {
    notifications.notify('errors', `Memoria de IA: ${error.message}`, { key: 'ai-memory-read' });
    throw error;
  }
  if (/^(reset|borrar memoria)$/i.test(prompt)) {
    delete memory[key];
    saveMemory(memory);
    return reply('Memoria de esta conversación borrada.');
  }

  const history = Array.isArray(memory[key]) ? memory[key] : [];
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...fitHistory(history, prompt),
  ];
  try {
    const answer = await askAI(messages);
    delete memory[key];
    memory[key] = [...messages.slice(1), { role: 'assistant', content: answer }].slice(-MAX_TURNS * 2);
    while (Object.keys(memory).length > MAX_CONVERSATIONS) delete memory[Object.keys(memory)[0]];
    saveMemory(memory, MEMORY_FILE, { immediate: false });
    return reply(answer);
  } catch (error) {
    const detail = error instanceof AIProviderError ? error.userMsg : 'Ocurrió un error interno al guardar la respuesta.';
    notifications.notify('errors', `IA (${process.env.AI_PROVIDER || 'openai-compatible'}): ${error.message}`, { key: `ai:${error.name}:${error.status || 'provider'}` });
    return reply(detail);
  }
}

module.exports = { id: 'ai', command: '#ai', aliases: ['#ia'], module: 'ai', handler, loadMemory, saveMemory, flushMemory, memoryKey };
