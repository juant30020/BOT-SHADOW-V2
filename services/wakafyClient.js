'use strict';

const PUBLIC_API_KEY = '@waka:alpha';
const DEFAULT_BASE_URL = 'https://api.wakafy.store';
const DEFAULT_AI_PATH = '/v1/ext/salsabytes/gpt-6';
const DEFAULT_AI_MODEL = 'gpt-6';

class WakafyError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'WakafyError';
    this.status = status;
  }
}

function resolveWakafyConfig(env = process.env) {
  const hasOfficialBase = typeof env.WAKAFY_BASE_URL === 'string' && env.WAKAFY_BASE_URL.trim();
  const baseValue = hasOfficialBase ? env.WAKAFY_BASE_URL.trim() : (env.WAKAFY_BASE || DEFAULT_BASE_URL);
  let base;
  try {
    base = new URL(baseValue);
  } catch {
    throw new WakafyError('WAKAFY_BASE_URL no contiene una URL válida.');
  }
  if (base.protocol !== 'https:' || base.username || base.password
    || (base.port && base.port !== '443') || base.hostname === 'localhost' || base.hostname.endsWith('.localhost')) {
    throw new WakafyError('WAKAFY_BASE_URL debe usar HTTPS sin credenciales ni puerto personalizado.');
  }
  const personalKey = typeof env.WAKAFY_API_KEY === 'string' ? env.WAKAFY_API_KEY.trim() : '';
  return {
    base,
    baseUrl: base.href,
    apiKey: personalKey || PUBLIC_API_KEY,
    isPublicKey: !personalKey || personalKey === PUBLIC_API_KEY,
    aiPath: env.WAKAFY_AI_PATH || DEFAULT_AI_PATH,
    aiModel: env.WAKAFY_AI_MODEL || DEFAULT_AI_MODEL,
  };
}

function headers(config, extra = {}) {
  return {
    authorization: `Bearer ${config.apiKey}`,
    'user-agent': 'BOT-SHADOW/1.0',
    ...extra,
  };
}

function statusError(status, detail = '') {
  const clean = String(detail || '').replace(/\s+/g, ' ').slice(0, 300);
  if (status === 401) return new WakafyError('Wakafy rechazó la autenticación. Configura WAKAFY_API_KEY o verifica la clave pública.', 401);
  if (status === 403) return new WakafyError('Wakafy no autorizó esta operación.', 403);
  if (status === 429) return new WakafyError('Wakafy alcanzó su límite de solicitudes. Inténtalo más tarde.', 429);
  if (status >= 500) return new WakafyError(`Wakafy reportó un error temporal del servidor (HTTP ${status}).`, status);
  return new WakafyError(clean || `Wakafy respondió HTTP ${status}.`, status);
}

async function readBoundedText(response, maxBytes = 250_000) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new WakafyError('La respuesta de Wakafy excede el límite permitido.');
  const text = await response.text();
  if (Buffer.byteLength(text) > maxBytes) throw new WakafyError('La respuesta de Wakafy excede el límite permitido.');
  return text;
}

async function fetchJson(config, route, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 60_000,
  method = 'GET',
  body,
  params,
  retries = 2,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new WakafyError('Este entorno de Node.js no ofrece fetch.');
  if (!route.startsWith('/') || route.startsWith('//')) throw new WakafyError('La ruta de Wakafy debe empezar con una sola barra.');
  const url = new URL(route, config.base);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(url, {
        method,
        headers: headers(config, body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
      });
      const raw = await readBoundedText(response);
      if (!response.ok) {
        const detail = (() => { try { return JSON.parse(raw)?.error || ''; } catch { return ''; } })();
        throw statusError(response.status, detail);
      }
      try { return JSON.parse(raw); } catch { throw new WakafyError('Wakafy devolvió una respuesta JSON inválida.'); }
    } catch (error) {
      lastError = error instanceof WakafyError
        ? error
        : new WakafyError(error.name === 'AbortError' ? 'Wakafy tardó demasiado en responder.' : `No se pudo contactar con Wakafy: ${error.message}`);
      const retryable = !lastError.status || lastError.status === 408 || lastError.status === 429 || lastError.status >= 500;
      if (!retryable || attempt === retries) throw lastError;
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

module.exports = {
  PUBLIC_API_KEY,
  DEFAULT_BASE_URL,
  DEFAULT_AI_PATH,
  DEFAULT_AI_MODEL,
  WakafyError,
  resolveWakafyConfig,
  headers,
  statusError,
  fetchJson,
};
