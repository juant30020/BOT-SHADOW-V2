const winston = require('winston');
const path = require('path');
const fs = require('fs');

const logsDir = path.join(__dirname, '..', 'logs');

if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });

const fileOpts = { maxsize: 5242880, maxFiles: 5 };

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format((info) => {
      if (typeof info.message === 'string') {
        info.message = redactValue(info.message);
      }
      if (typeof info.stack === 'string') info.stack = redactValue(info.stack);
      return info;
    })(),
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.splat(),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({ ...fileOpts, filename: path.join(logsDir, 'error.log'), level: 'error' }),
    new winston.transports.File({ ...fileOpts, filename: path.join(logsDir, 'combined.log') }),
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format((info) => (info.fileOnly ? false : info))(),
        winston.format.colorize(),
        winston.format.timestamp({ format: 'HH:mm:ss' }),
        winston.format.printf(({ level, message, timestamp, stack }) =>
          stack
            ? `[${timestamp}] ${level}: ${message}\n${stack}`
            : `[${timestamp}] ${level}: ${message}`
        )
      ),
    }),
  ],
});

function describe(v) {
  if (v instanceof Error) return v.stack || v.message;
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

function redactValue(value) {
  return String(value)
    .replace(/\bgsk_[A-Za-z0-9_-]{8,}\b/g, '[CLAVE_OCULTA]')
    .replace(/\b(?:gsk|sk)-(?:[A-Za-z0-9_-]{8,})/gi, '[CLAVE_OCULTA]')
    .replace(/(Authorization\s*[:=]\s*(?:Bearer\s+)?)[^\s;,]+/gi, '$1[OCULTO]')
    .replace(/((?:GROQ|WAKAFY|OPENAI)_API_KEY\s*[=:]\s*)[^\s,]+/gi, '$1[OCULTO]');
}


const subscribers = new Set();

function subscribe(listener) {
  if (typeof listener !== 'function') throw new TypeError('El suscriptor de logs debe ser una función.');
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

for (const level of ['error', 'warn', 'info', 'debug']) {
  const original = logger[level].bind(logger);
  logger[level] = (msg, ...rest) => {
    const rendered = !rest.length
      ? (msg instanceof Error ? (msg.stack || msg.message) : String(msg))
      : `${msg instanceof Error ? (msg.stack || msg.message) : String(msg)} ${rest.map(describe).join(' ')}`;
    const safeMessage = redactValue(rendered);
    if (subscribers.size) {
      const entry = {
        level,
        message: safeMessage,
        stack: msg instanceof Error && msg.stack ? redactValue(msg.stack) : null,
        at: Date.now(),
      };
      for (const fn of subscribers) {
        try { fn(entry); } catch {}
      }
    }
    if (!rest.length) return original(msg);
    const head = msg instanceof Error ? (msg.stack || msg.message) : String(msg);
    return original(`${head} ${rest.map(describe).join(' ')}`);
  };
}

logger.subscribe = subscribe;
module.exports = logger;
