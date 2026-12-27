'use strict';

const { redact } = require('../notifications/service');

const SECRET_KEYS_RE = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|token|authorization|cookie|csrf|private[_-]?key|noise[_-]?key|enc[_-]?key|signed[_-]?pre[_-]?key|creds)/i;
// Estados y contadores (apiKeyStatus, totalTokens…) no son secretos y el panel los necesita.
const SAFE_KEYS_RE = /(?:Status|Configured|Enabled|Url)$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function redactText(value) {
  // El recorte a 3000 es para avisos de WhatsApp; aquí partiría códigos QR y documentos.
  return redact(String(value || ''), Infinity)
    .replace(/\bgsk_[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\b(?:gsk|sk)-[A-Za-z0-9_-]{8,}\b/gi, '[redacted]')
    .replace(/((?:GROQ|WAKAFY|OPENAI|SHADOW_PANEL)_[A-Z0-9_]*(?:KEY|PASSWORD|SECRET|TOKEN)\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]');
}

function redactSensitive(value, depth = 0, seen = new WeakSet()) {
  if (value == null) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactText(value.message),
      stack: value.stack ? redactText(value.stack) : undefined,
    };
  }
  if (depth > 8 || typeof value !== 'object') return '[truncated]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.slice(0, 5000).map(item => redactSensitive(item, depth + 1, seen));
    }

    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      if (SECRET_KEYS_RE.test(key) && !SAFE_KEYS_RE.test(key) && typeof item !== 'number' && item !== undefined && item !== null && item !== '') {
        out[key] = typeof item === 'boolean' ? item : '[redacted]';
      } else {
        out[key] = redactSensitive(item, depth + 1, seen);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function parseCookies(header) {
  const result = {};
  if (typeof header !== 'string' || !header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key || FORBIDDEN_KEYS.has(key)) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

class SlidingWindowLimiter {
  constructor({ maxAttempts, windowMs, blockMs = 0, now = () => Date.now() }) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.blockMs = blockMs;
    this.now = now;
    this.hits = new Map();
    this.blockedUntil = new Map();
  }

  check(key, consume = true) {
    const now = this.now();
    const blocked = this.blockedUntil.get(key);
    if (blocked && blocked > now) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((blocked - now) / 1000)) };
    }
    if (blocked) {
      this.blockedUntil.delete(key);
      this.hits.delete(key);
    }

    const list = (this.hits.get(key) || []).filter(ts => now - ts < this.windowMs);
    if (list.length >= this.maxAttempts) {
      if (this.blockMs > 0) this.blockedUntil.set(key, now + this.blockMs);
      this.hits.set(key, list);
      const retryMs = this.blockMs > 0 ? this.blockMs : Math.max(1000, list[0] + this.windowMs - now);
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
    }
    if (consume) {
      list.push(now);
      this.hits.set(key, list);
    }
    return { allowed: true, remaining: Math.max(0, this.maxAttempts - list.length) };
  }

  recordFailure(key) {
    const now = this.now();
    const list = (this.hits.get(key) || []).filter(ts => now - ts < this.windowMs);
    list.push(now);
    this.hits.set(key, list);
    if (list.length >= this.maxAttempts) {
      if (this.blockMs > 0) this.blockedUntil.set(key, now + this.blockMs);
      const retryMs = this.blockMs > 0 ? this.blockMs : Math.max(1000, list[0] + this.windowMs - now);
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
    }
    return { allowed: true, remaining: Math.max(0, this.maxAttempts - list.length) };
  }

  reset(key) {
    this.hits.delete(key);
    this.blockedUntil.delete(key);
  }
}

class HttpInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'HttpInputError';
    this.status = status;
  }
}

async function readJsonBody(req, { maxBytes = 256 * 1024 } = {}) {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpInputError('El cuerpo de la solicitud supera el límite permitido.', 413);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpInputError('El cuerpo de la solicitud supera el límite permitido.', 413);
    }
    chunks.push(buf);
  }
  if (!total) return {};
  const raw = Buffer.concat(chunks, total).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpInputError('JSON inválido en la solicitud.', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpInputError('Se esperaba un objeto JSON válido.', 400);
  }
  return sanitizeObject(parsed);
}

function sanitizeObject(obj, depth = 0) {
  if (depth > 8 || obj == null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(item => sanitizeObject(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = sanitizeObject(v, depth + 1);
  }
  return out;
}

function isOriginAllowed(req) {
  const origin = req.headers?.origin;
  const host = req.headers?.host;
  if (!origin) return true;
  if (!host) return false;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === String(host).toLowerCase();
  } catch {
    return false;
  }
}

function validatePort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

function validateGroupJid(jid) {
  return typeof jid === 'string' && /^[A-Za-z0-9._-]{1,80}@g\.us$/.test(jid);
}

const VALID_OVERRIDE_MODULES = new Set(['stickers', 'utilities', 'downloads', 'ai', 'hd', 'groups', 'purga']);
const VALID_GROUP_TOOLS = new Set(['welcome', 'goodbye', 'antilink', 'antidelete', 'hidetag', 'kick', 'add', 'promote', 'demote']);

function validateGroupOverridePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new HttpInputError('Configuración de grupo inválida.');
  }
  const clean = {};
  if (patch.inheritGlobal !== undefined) {
    if (typeof patch.inheritGlobal !== 'boolean') throw new HttpInputError('inheritGlobal debe ser booleano.');
    clean.inheritGlobal = patch.inheritGlobal;
  }
  if (patch.blocked !== undefined) {
    if (typeof patch.blocked !== 'boolean') throw new HttpInputError('blocked debe ser booleano.');
    clean.blocked = patch.blocked;
  }
  if (patch.prefix !== undefined) {
    if (patch.prefix !== null && (typeof patch.prefix !== 'string' || !/^[^\p{L}\p{N}\s]{1,4}$/u.test(patch.prefix))) {
      throw new HttpInputError('Prefijo de grupo inválido (1-4 signos de puntuación o null para heredar).');
    }
    clean.prefix = patch.prefix;
  }
  if (patch.modules !== undefined) {
    if (!patch.modules || typeof patch.modules !== 'object' || Array.isArray(patch.modules)) {
      throw new HttpInputError('modules debe ser un objeto.');
    }
    clean.modules = {};
    for (const [k, v] of Object.entries(patch.modules)) {
      if (!VALID_OVERRIDE_MODULES.has(k) || typeof v !== 'boolean') {
        throw new HttpInputError(`Módulo inválido en override de grupo: ${k}`);
      }
      clean.modules[k] = v;
    }
  }
  if (patch.tools !== undefined) {
    if (!patch.tools || typeof patch.tools !== 'object' || Array.isArray(patch.tools)) {
      throw new HttpInputError('tools debe ser un objeto.');
    }
    clean.tools = {};
    for (const [k, v] of Object.entries(patch.tools)) {
      if (!VALID_GROUP_TOOLS.has(k) || typeof v !== 'boolean') {
        throw new HttpInputError(`Herramienta inválida en override de grupo: ${k}`);
      }
      clean.tools[k] = v;
    }
  }
  for (const msgKey of ['welcomeMessage', 'goodbyeMessage']) {
    if (patch[msgKey] !== undefined) {
      if (patch[msgKey] !== null && typeof patch[msgKey] !== 'string') {
        throw new HttpInputError(`${msgKey} debe ser texto o null.`);
      }
      clean[msgKey] = patch[msgKey] ? patch[msgKey].slice(0, 1500) : null;
    }
  }
  if (patch.rateLimit !== undefined) {
    if (patch.rateLimit !== null && typeof patch.rateLimit !== 'boolean') {
      throw new HttpInputError('rateLimit debe ser booleano o null.');
    }
    clean.rateLimit = patch.rateLimit;
  }
  if (patch.providers !== undefined) {
    if (patch.providers !== null && (typeof patch.providers !== 'object' || Array.isArray(patch.providers))) {
      throw new HttpInputError('providers debe ser un objeto o null.');
    }
    if (patch.providers === null) {
      clean.providers = null;
    } else {
      clean.providers = {};
      if (patch.providers.ai !== undefined) {
        if (patch.providers.ai !== null && !['groq', 'wakafy', 'openai-compatible'].includes(patch.providers.ai)) {
          throw new HttpInputError('Proveedor de IA inválido.');
        }
        clean.providers.ai = patch.providers.ai;
      }
      if (patch.providers.downloads !== undefined) {
        if (patch.providers.downloads !== null && patch.providers.downloads !== 'wakafy') {
          throw new HttpInputError('Proveedor de descargas inválido.');
        }
        clean.providers.downloads = patch.providers.downloads;
      }
    }
  }
  if (patch.notes !== undefined) {
    clean.notes = patch.notes ? String(patch.notes).slice(0, 500) : '';
  }
  return clean;
}

module.exports = {
  HttpInputError,
  SlidingWindowLimiter,
  isOriginAllowed,
  parseCookies,
  readJsonBody,
  redactSensitive,
  redactText,
  sanitizeObject,
  validateGroupJid,
  validateGroupOverridePatch,
  validatePort,
};
