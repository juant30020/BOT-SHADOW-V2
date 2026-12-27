'use strict';

const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');
const { resolveWakafyConfig, fetchJson, WakafyError } = require('./wakafyClient');

const aiRequestContext = new AsyncLocalStorage();
const aiObservers = new Set();

function runWithAiContext(context, fn) {
  return aiRequestContext.run(context || {}, fn);
}

function subscribeAiMetrics(fn) {
  if (typeof fn !== 'function') return () => {};
  aiObservers.add(fn);
  return () => aiObservers.delete(fn);
}

function emitAiMetric(metric) {
  for (const fn of aiObservers) {
    try { fn(metric); } catch {}
  }
}

const MAX_BODY_BYTES = 250_000;
// Los proveedores reservan max_tokens contra la cuota por minuto: pedir de más provoca 413 y 429.
const DEFAULT_OUTPUT_TOKENS = 2_048;
const DEFAULT_TIMEOUT_MS = 60_000;
const TOTAL_BUDGET_MS = 120_000;
const SHORT_WAIT_MS = 8_000;
const PROVIDERS = ['groq', 'openai-compatible', 'wakafy'];

function outputTokens(env = process.env) {
  const value = Number.parseInt(env.AI_MAX_OUTPUT_TOKENS, 10);
  if (!Number.isFinite(value) || value < 256) return DEFAULT_OUTPUT_TOKENS;
  return Math.min(value, 32_768);
}

const KINDS = {
  auth: 'El proveedor de IA rechazó la clave configurada. El propietario debe revisarla en el panel.',
  forbidden: 'La clave de IA no tiene permiso para esta operación.',
  model: 'El modelo de IA configurado no existe o fue retirado. El propietario debe elegir otro en el panel.',
  quota: 'Se agotó la cuota de la IA. Vuelve a intentarlo más tarde.',
  rate: 'La IA está recibiendo demasiadas consultas. Inténtalo en unos segundos.',
  size: 'La conversación es demasiado larga para este modelo. Escribe `#ai reset` y vuelve a preguntar.',
  timeout: 'La IA tardó demasiado en responder. Inténtalo de nuevo.',
  network: 'No se pudo contactar con la IA. Revisa la conexión a internet.',
  server: 'El proveedor de IA tiene un problema temporal. Inténtalo en unos minutos.',
  config: 'La IA no está configurada todavía. El propietario puede hacerlo desde el panel.',
  empty: 'La IA no devolvió ningún texto. Prueba a reformular la pregunta.',
  other: 'No se pudo completar la consulta de IA. Revisa el proveedor y sus límites.',
};

function classify(status, code = '', detail = '') {
  const text = `${code} ${detail}`.toLowerCase();
  if (/context_length|too large|reduce (?:the|your) (?:length|message)|maximum context/.test(text) || status === 413) return 'size';
  if (/model_not_found|decommission|does not exist|model_not_active/.test(text)) return 'model';
  if (/insufficient_quota|billing|per day|\btpd\b|\brpd\b/.test(text)) return 'quota';
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'model';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate';
  if (status >= 500) return 'server';
  return 'other';
}

class AIProviderError extends Error {
  constructor(message, status, { kind, retryAfterMs = null } = {}) {
    super(message);
    this.name = 'AIProviderError';
    this.status = status;
    this.kind = kind || classify(status);
    this.retryAfterMs = retryAfterMs;
    this.userMsg = KINDS[this.kind] || KINDS.other;
  }
}

function retryAfter(response) {
  const raw = response.headers?.get?.('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 24 * 3_600_000) : null;
}

/** Recuerda qué proveedor y modelo está fallando para no insistir contra él. */
const circuit = new Map();
const COOLDOWN = { auth: 10 * 60_000, forbidden: 10 * 60_000, model: 10 * 60_000, quota: 30 * 60_000, rate: 30_000 };

function circuitKey(target) {
  const secret = crypto.createHash('sha256').update(String(target.apiKey || '')).digest('hex').slice(0, 12);
  return `${target.provider}|${target.model}|${target.base}|${secret}`;
}

function noteFailure(target, error) {
  const key = circuitKey(target);
  const entry = circuit.get(key) || { failures: 0, until: 0 };
  entry.failures++;
  let pause = COOLDOWN[error.kind] || 0;
  if (error.retryAfterMs) pause = Math.max(pause === COOLDOWN.rate ? 0 : pause, error.retryAfterMs);
  if (['server', 'timeout', 'network'].includes(error.kind) && entry.failures >= 3) pause = 60_000;
  if (pause) entry.until = Date.now() + pause;
  Object.assign(entry, { kind: error.kind, at: Date.now(), provider: target.provider, model: target.model });
  if (circuit.size > 100) circuit.delete(circuit.keys().next().value);
  circuit.set(key, entry);
}

function aiHealth() {
  return [...circuit.values()].map(({ provider, model, kind, failures, until, at }) => ({
    provider, model, kind, failures, lastFailureAt: at, pausedUntil: until > Date.now() ? until : null,
  }));
}

async function boundedText(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new AIProviderError('La respuesta de IA excede el límite de tamaño.');
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_BODY_BYTES) {
          await reader.cancel();
          throw new AIProviderError('La respuesta de IA excede el límite de tamaño.');
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks, length).toString('utf8');
  }
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new AIProviderError('La respuesta de IA excede el límite de tamaño.');
  return text;
}

function providerUrl(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new AIProviderError(`${label} no tiene una URL válida.`); }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new AIProviderError(`${label} debe ser una URL HTTPS sin credenciales embebidas.`);
  }
  return url;
}

async function postJson(url, headers, payload, fetchImpl, timeoutMs) {
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new AIProviderError('La consulta de IA excede el límite de tamaño.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  timer.unref?.();
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
      signal: controller.signal,
      redirect: 'error',
    });
  } catch (error) {
    clearTimeout(timer);
    const timedOut = controller.signal.aborted;
    throw new AIProviderError(
      timedOut ? 'El proveedor de IA tardó demasiado.' : `No se pudo contactar al proveedor de IA: ${error.message}`,
      timedOut ? 408 : undefined,
      { kind: timedOut ? 'timeout' : 'network' },
    );
  }
  try {
    const raw = await boundedText(response);
    if (!response.ok) {
      let info = {};
      try { info = JSON.parse(raw)?.error || {}; } catch {}
      const code = String(info.code || info.type || '').replace(/[^\w.-]/g, '').slice(0, 60);
      throw new AIProviderError(`El proveedor de IA respondió HTTP ${response.status}${code ? ` (${code})` : ''}.`, response.status, {
        kind: classify(response.status, code, String(info.message || '').slice(0, 500)),
        retryAfterMs: retryAfter(response),
      });
    }
    let result;
    try { result = JSON.parse(raw); } catch { throw new AIProviderError('El proveedor de IA devolvió una respuesta JSON inválida.'); }
    return result;
  } catch (error) {
    if (error instanceof AIProviderError) throw error;
    // El cuerpo también puede cortarse o vencer a mitad de la lectura.
    const timedOut = controller.signal.aborted;
    throw new AIProviderError(timedOut ? 'El proveedor de IA tardó demasiado.' : `Se cortó la respuesta de IA: ${error.message}`,
      timedOut ? 408 : undefined, { kind: timedOut ? 'timeout' : 'network' });
  } finally {
    clearTimeout(timer);
  }
}

function extractCompatibleText(result) {
  const content = result?.choices?.[0]?.message?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter(part => part?.type === 'text').map(part => part.text || '').join('\n')
      : '';
  if (!text.trim()) throw new AIProviderError('El proveedor de IA no devolvió texto.', undefined, { kind: 'empty' });
  return text.trim();
}

const listOf = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean);
const configError = message => new AIProviderError(message, undefined, { kind: 'config' });

/** Modelos concretos de un proveedor, el principal primero. */
function targetsFor(provider, env) {
  if (provider === 'groq') {
    const apiKey = String(env.GROQ_API_KEY || '').trim();
    if (!apiKey) throw configError('Falta GROQ_API_KEY para usar Groq como proveedor de IA.');
    const model = String(env.GROQ_MODEL || '').trim();
    if (!model) throw configError('Falta GROQ_MODEL. Configura un modelo activo obtenido mediante GET /models.');
    const base = providerUrl(env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', 'GROQ_BASE_URL');
    return [...new Set([model, ...listOf(env.GROQ_FALLBACK_MODELS)])].slice(0, 4)
      .map(name => ({ provider, model: name, apiKey, base: base.href }));
  }
  if (provider === 'openai-compatible') {
    const base = providerUrl(env.OPENAI_BASE_URL || 'https://api.openai.com/v1', 'OPENAI_BASE_URL');
    return [{ provider, model: env.OPENAI_MODEL || 'gpt-4o-mini', apiKey: env.OPENAI_API_KEY || '', base: base.href }];
  }
  if (provider === 'wakafy') {
    let config;
    try { config = resolveWakafyConfig(env); } catch (error) { throw configError(error.message); }
    return [{ provider, model: config.aiModel, apiKey: config.apiKey, base: config.baseUrl, config }];
  }
  throw configError(`Proveedor de IA no soportado: ${provider}.`);
}

/**
 * Orden de intento. AI_FALLBACK acepta "off", "auto" o una lista. En automático solo entran
 * proveedores a los que el propietario puso su propia clave: nadie más recibe conversaciones.
 */
function fallbackProviders(primary, env) {
  const setting = String(env.AI_FALLBACK || 'auto').trim().toLowerCase();
  if (setting === 'off') return [];
  const ownKey = {
    groq: env.GROQ_API_KEY && env.GROQ_MODEL,
    'openai-compatible': env.OPENAI_API_KEY,
    wakafy: env.WAKAFY_API_KEY,
  };
  const wanted = setting === 'auto' ? PROVIDERS.filter(name => ownKey[name]) : listOf(setting).filter(name => PROVIDERS.includes(name));
  return wanted.filter(name => name !== primary);
}

async function requestTarget(target, messages, { env, fetchImpl, timeoutMs }) {
  if (target.provider === 'wakafy') {
    try {
      const result = await fetchJson(target.config, target.config.aiPath, {
        fetchImpl, timeoutMs, method: 'POST', body: { messages, model: target.model }, retries: 0,
      });
      if (typeof result?.text !== 'string' || !result.text.trim()) throw new AIProviderError('Wakafy no devolvió texto.', undefined, { kind: 'empty' });
      return { text: result.text.trim(), usage: null };
    } catch (error) {
      if (!(error instanceof WakafyError)) throw error;
      const kind = error.status ? classify(error.status) : /tardó demasiado/.test(error.message) ? 'timeout' : 'network';
      throw new AIProviderError(error.message, error.status, { kind });
    }
  }
  const url = new URL('chat/completions', target.base.endsWith('/') ? target.base : `${target.base}/`);
  const headers = target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {};
  let payload = { model: target.model, messages, max_tokens: outputTokens(env) };
  for (let shrink = 0; ; shrink++) {
    try {
      const result = await postJson(url, headers, payload, fetchImpl, timeoutMs);
      return { text: extractCompatibleText(result), usage: result?.usage || null };
    } catch (error) {
      if (error.kind !== 'size' || !error.status || shrink >= 2) throw error;
      // Conserva las instrucciones y la pregunta; sacrifica historial y longitud de respuesta.
      const [system, ...rest] = payload.messages;
      const keep = system?.role === 'system' ? [system] : [];
      const history = system?.role === 'system' ? rest : payload.messages;
      payload = { ...payload, max_tokens: Math.max(512, Math.floor(payload.max_tokens / 2)), messages: [...keep, ...history.slice(-Math.max(1, Math.floor(history.length / 2)))] };
    }
  }
}

async function askAI(messages, options = {}) {
  return (await askAIDetailed(messages, options)).text;
}

async function askAIDetailed(messages, {
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = Math.min(180_000, Math.max(5_000, (Number(env.AI_TIMEOUT_SECONDS) || DEFAULT_TIMEOUT_MS / 1000) * 1000)),
  budgetMs = TOTAL_BUDGET_MS,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  if (typeof fetchImpl !== 'function') throw new AIProviderError('Este entorno de Node.js no ofrece fetch.');
  const primary = String(aiRequestContext.getStore()?.provider || env.AI_PROVIDER || 'openai-compatible').toLowerCase();
  const startedAt = Date.now();
  const contextChars = Array.isArray(messages) ? messages.reduce((sum, m) => sum + String(m?.content || '').length, 0) : 0;
  if (Buffer.byteLength(JSON.stringify(messages) || '') > MAX_BODY_BYTES) {
    throw new AIProviderError('La consulta de IA excede el límite de tamaño.', undefined, { kind: 'size' });
  }

  // El proveedor elegido debe estar bien configurado; los de respaldo se omiten si no lo están.
  const targets = targetsFor(primary, env);
  for (const name of fallbackProviders(primary, env)) {
    try { targets.push(...targetsFor(name, env)); } catch {}
  }

  let firstError = null;
  let soonest = Infinity;
  for (const target of targets) {
    const state = circuit.get(circuitKey(target));
    if (state?.until > Date.now()) {
      soonest = Math.min(soonest, state.until);
      firstError = firstError || new AIProviderError(`${target.provider} (${target.model}) está en pausa tras un fallo reciente.`, undefined, { kind: state.kind });
      continue;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = budgetMs - (Date.now() - startedAt);
      if (remaining < 1000) break;
      const attemptAt = Date.now();
      try {
        const { text, usage } = await requestTarget(target, messages, { env, fetchImpl, timeoutMs: Math.min(timeoutMs, remaining) });
        circuit.delete(circuitKey(target));
        const tokens = usage?.total_tokens ?? null;
        emitAiMetric({
          provider: target.provider, model: target.model, durationMs: Date.now() - attemptAt, contextChars, ok: true,
          outputChars: text.length, fallback: target !== targets[0],
          promptTokens: usage?.prompt_tokens ?? null, completionTokens: usage?.completion_tokens ?? null, totalTokens: tokens,
        });
        return { text, provider: target.provider, model: target.model, tokens, fallback: target !== targets[0] };
      } catch (raw) {
        const error = raw instanceof AIProviderError ? raw : new AIProviderError(raw?.message || 'Fallo de IA desconocido.');
        firstError = firstError || error;
        emitAiMetric({ provider: target.provider, model: target.model, durationMs: Date.now() - attemptAt, contextChars, ok: false, status: error.status || null, kind: error.kind });
        const shortWait = error.kind === 'rate' && error.retryAfterMs !== null && error.retryAfterMs <= SHORT_WAIT_MS;
        const transient = ['server', 'network', 'empty'].includes(error.kind) || shortWait;
        if (!transient || attempt === 2) { noteFailure(target, error); break; }
        await sleep(shortWait ? error.retryAfterMs + 250 : 400 * (attempt + 1));
      }
    }
  }
  const error = firstError || new AIProviderError('El proveedor de IA tardó demasiado.', 408);
  if (Number.isFinite(soonest) && ['rate', 'quota', 'server', 'network', 'timeout'].includes(error.kind)) {
    const seconds = Math.max(1, Math.ceil((soonest - Date.now()) / 1000));
    error.userMsg += ` Reintento disponible en ${seconds >= 90 ? `${Math.ceil(seconds / 60)} min` : `${seconds} s`}.`;
  }
  throw error;
}

module.exports = {
  AIProviderError,
  askAI,
  askAIDetailed,
  aiHealth,
  resetAiCircuit: () => circuit.clear(),
  fallbackProviders,
  extractCompatibleText,
  runWithAiContext,
  subscribeAiMetrics,
  MAX_BODY_BYTES,
  DEFAULT_OUTPUT_TOKENS,
  outputTokens,
};
