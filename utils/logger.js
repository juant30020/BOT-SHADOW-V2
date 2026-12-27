'use strict';

const winston = require('winston');
const path = require('path');
const fs = require('fs');
const { LOG_DIR, IS_TEST } = require('../config/paths');

const LEVELS = ['error', 'warn', 'info', 'debug'];
const fileOpts = { maxsize: 5 * 1024 * 1024, maxFiles: 5, tailable: true };

try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}

const SECRET_ENV = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE)$/;

function redactValue(value) {
  let text = String(value)
    .replace(/\bgsk_[A-Za-z0-9_-]{8,}\b/g, '[CLAVE_OCULTA]')
    .replace(/\b(?:gsk|sk)-(?:[A-Za-z0-9_-]{8,})/gi, '[CLAVE_OCULTA]')
    .replace(/(Authorization\s*[:=]\s*(?:Bearer\s+)?)[^\s;,]+/gi, '$1[OCULTO]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=:@-]{8,}/gi, 'Bearer [OCULTO]')
    .replace(/((?:GROQ|WAKAFY|OPENAI)_API_KEY\s*[=:]\s*)[^\s,]+/gi, '$1[OCULTO]')
    .replace(/((?:password|contraseña|passwd|token|secret|cookie)["']?\s*[=:]\s*["']?)[^\s"',;]{4,}/gi, '$1[OCULTO]')
    // Teléfonos y LID: bastan los últimos cuatro dígitos para diagnosticar.
    .replace(/\b\d{4,16}(\d{4})(?=(?::\d+)?@(?:s\.whatsapp\.net|c\.us|lid)\b)/g, '***$1')
    .replace(/([@+])\d{4,12}(\d{4})\b(?!@g\.us)/g, '$1***$2');
  // Los valores secretos reales del entorno nunca se escriben, sea cual sea su formato.
  for (const [name, secret] of Object.entries(process.env)) {
    if (SECRET_ENV.test(name) && typeof secret === 'string' && secret.length >= 8 && text.includes(secret)) {
      text = text.split(secret).join('[OCULTO]');
    }
  }
  return text;
}

function describe(v) {
  if (v instanceof Error) return v.stack || v.message;
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

// ── Consola ───────────────────────────────────────────────────────────────
// Si la ventana se cierra o la tubería se rompe, escribir en stdout falla. Antes ese fallo
// llegaba al manejador global, que volvía a escribir en la consola: bucle infinito.
let consoleAlive = true;
function disableConsole() {
  if (!consoleAlive) return;
  consoleAlive = false;
  try { logger.remove(consoleTransport); } catch {}
}
for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', disableConsole);
}

const consoleTransport = new winston.transports.Console({
  silent: IS_TEST && !process.env.SHADOW_TEST_LOGS,
  format: winston.format.combine(
    winston.format((info) => (info.fileOnly ? false : info))(),
    winston.format.colorize(),
    winston.format.timestamp({ format: 'HH:mm:ss' }),
    winston.format.printf(({ level, message, timestamp, stack }) =>
      stack ? `[${timestamp}] ${level}: ${message}\n${stack}` : `[${timestamp}] ${level}: ${message}`),
  ),
});
const writeConsole = consoleTransport.log.bind(consoleTransport);
consoleTransport.log = (info, callback) => {
  try { return writeConsole(info, callback); } catch { disableConsole(); callback?.(); return true; }
};

const requestedLevel = String(process.env.SHADOW_LOG_LEVEL || 'info').toLowerCase();
const logger = winston.createLogger({
  level: LEVELS.includes(requestedLevel) ? requestedLevel : 'info',
  exitOnError: false,
  format: winston.format.combine(
    winston.format((info) => {
      if (typeof info.message === 'string') info.message = redactValue(info.message);
      if (typeof info.stack === 'string') info.stack = redactValue(info.stack);
      const tag = typeof info.message === 'string' && info.message.match(/^\[([\p{L}\p{N} ._-]{2,40})\]/u);
      if (tag) info.module = tag[1];
      return info;
    })(),
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.splat(),
    winston.format.json(),
  ),
  transports: [
    new winston.transports.File({ ...fileOpts, filename: path.join(LOG_DIR, 'error.log'), level: 'error' }),
    new winston.transports.File({ ...fileOpts, filename: path.join(LOG_DIR, 'combined.log') }),
    consoleTransport,
  ],
});

// Un transporte sin escritura (disco lleno o retirado) no puede tumbar el proceso.
const health = { transportErrors: 0, lastTransportError: null, suppressed: 0 };
const onTransportError = (error) => {
  health.transportErrors++;
  health.lastTransportError = String(error?.message || error);
};
logger.on('error', onTransportError);
for (const transport of logger.transports) transport.on('error', onTransportError);

// ── Antirrepetición ───────────────────────────────────────────────────────
// Un fallo que se repite cientos de veces por segundo queda resumido en una sola línea.
const REPEAT_WINDOW_MS = 10_000;
const REPEAT_MAX = 15;
const repeats = new Map();

function admit(level, message, now = Date.now()) {
  const key = `${level}|${message.slice(0, 300).replace(/\d+/g, '#')}`;
  const entry = repeats.get(key);
  if (!entry || now - entry.at >= REPEAT_WINDOW_MS) {
    repeats.set(key, { at: now, count: 1 });
    if (repeats.size > 500) {
      for (const [k, v] of repeats) if (now - v.at >= REPEAT_WINDOW_MS) repeats.delete(k);
      while (repeats.size > 500) repeats.delete(repeats.keys().next().value);
    }
    const hidden = entry ? entry.count - REPEAT_MAX : 0;
    return { ok: true, note: hidden > 0 ? ` (repetido ${hidden} veces más en los últimos ${Math.round((now - entry.at) / 1000)} s)` : '' };
  }
  entry.count++;
  if (entry.count <= REPEAT_MAX) return { ok: true, note: '' };
  health.suppressed++;
  return { ok: false, note: '' };
}

const subscribers = new Set();

function subscribe(listener) {
  if (typeof listener !== 'function') throw new TypeError('El suscriptor de logs debe ser una función.');
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

for (const level of LEVELS) {
  const original = logger[level].bind(logger);
  logger[level] = (msg, ...rest) => {
    const head = msg instanceof Error ? (msg.stack || msg.message) : String(msg);
    const rendered = rest.length ? `${head} ${rest.map(describe).join(' ')}` : head;
    const gate = level === 'info' || level === 'debug' ? { ok: true, note: '' } : admit(level, rendered);
    if (!gate.ok) return logger;
    if (subscribers.size) {
      const entry = {
        level,
        message: redactValue(rendered),
        stack: msg instanceof Error && msg.stack ? redactValue(msg.stack) : null,
        at: Date.now(),
      };
      for (const fn of subscribers) {
        try { fn(entry); } catch {}
      }
    }
    try {
      return original(!rest.length && msg instanceof Error && !gate.note ? msg : `${rendered}${gate.note}`);
    } catch { return logger; }
  };
}

logger.subscribe = subscribe;
logger.redact = redactValue;
logger.health = () => ({ ...health, consoleAlive });
logger.LOG_DIR = LOG_DIR;
module.exports = logger;
