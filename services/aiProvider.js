'use strict';

const { AsyncLocalStorage } = require('async_hooks');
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
const MAX_OUTPUT_CHARS = 12_000;

class AIProviderError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'AIProviderError';
    this.status = status;
    this.userMsg = 'No se pudo completar la consulta de IA. Revisa el proveedor y sus límites.';
  }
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
    throw new AIProviderError(error.name === 'AbortError' ? 'El proveedor de IA tardó demasiado.' : `No se pudo contactar al proveedor de IA: ${error.message}`, error.name === 'AbortError' ? 408 : undefined);
  }
  try {
    const raw = await boundedText(response);
    if (!response.ok) throw new AIProviderError(`El proveedor de IA respondió HTTP ${response.status}.`, response.status);
    let result;
    try { result = JSON.parse(raw); } catch { throw new AIProviderError('El proveedor de IA devolvió una respuesta JSON inválida.'); }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

async function postJsonWithRetry(url, headers, payload, fetchImpl, timeoutMs) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await postJson(url, headers, payload, fetchImpl, timeoutMs);
    } catch (error) {
      lastError = error;
      const retryable = !error.status || error.status === 408 || error.status === 429 || error.status >= 500;
      if (!retryable || attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError;
}

function extractCompatibleText(result) {
  const content = result?.choices?.[0]?.message?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter(part => part?.type === 'text').map(part => part.text || '').join('\n')
      : '';
  if (!text.trim()) throw new AIProviderError('El proveedor de IA no devolvió texto.');
  return text.trim().slice(0, MAX_OUTPUT_CHARS);
}

async function askAI(messages, {
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 120_000,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new AIProviderError('Este entorno de Node.js no ofrece fetch.');
  const contextualProvider = aiRequestContext.getStore()?.provider;
  const provider = String(contextualProvider || env.AI_PROVIDER || 'openai-compatible').toLowerCase();
  const startedAt = Date.now();
  const contextChars = Array.isArray(messages) ? messages.reduce((sum, m) => sum + String(m?.content || '').length, 0) : 0;
  const recordMetric = (ok, extra = {}) => emitAiMetric({
    provider,
    durationMs: Date.now() - startedAt,
    contextChars,
    ok,
    ...extra,
  });

  if (provider === 'groq') {
    const apiKey = String(env.GROQ_API_KEY || '').trim();
    if (!apiKey) throw new AIProviderError('Falta GROQ_API_KEY para usar Groq como proveedor de IA.');
    const model = String(env.GROQ_MODEL || '').trim();
    if (!model) throw new AIProviderError('Falta GROQ_MODEL. Configura un modelo activo obtenido mediante GET /models.');
    const base = providerUrl(env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', 'GROQ_BASE_URL');
    const url = new URL('chat/completions', base.href.endsWith('/') ? base : `${base.href}/`);
    try {
      const result = await postJsonWithRetry(url, { authorization: `Bearer ${apiKey}` }, {
        model,
        messages,
        max_tokens: 400,
      }, fetchImpl, timeoutMs);
      const text = extractCompatibleText(result);
      recordMetric(true, {
        model,
        outputChars: text.length,
        promptTokens: result?.usage?.prompt_tokens ?? null,
        completionTokens: result?.usage?.completion_tokens ?? null,
        totalTokens: result?.usage?.total_tokens ?? null,
      });
      return text;
    } catch (error) {
      recordMetric(false, { model, status: error?.status || null });
      if (error instanceof AIProviderError) {
        if (error.status === 401) error.userMsg = 'Groq rechazó GROQ_API_KEY. Configura una clave válida.';
        if (error.status === 403) error.userMsg = 'Groq no autorizó la operación con esta clave.';
        if (error.status === 404) error.userMsg = 'Groq no encontró el modelo o endpoint configurado.';
        if (error.status === 429) error.userMsg = 'Groq alcanzó el límite de solicitudes o cuota.';
        if (error.status >= 500) error.userMsg = 'Groq está experimentando un error temporal.';
      }
      throw error;
    }
  }
  if (provider === 'openai-compatible') {
    const apiKey = env.OPENAI_API_KEY;
    const base = providerUrl(env.OPENAI_BASE_URL || 'https://api.openai.com/v1', 'OPENAI_BASE_URL');
    const url = new URL('chat/completions', base.href.endsWith('/') ? base : `${base.href}/`);
    const model = env.OPENAI_MODEL || 'gpt-4o-mini';
    try {
      const result = await postJsonWithRetry(url, apiKey ? { authorization: `Bearer ${apiKey}` } : {}, {
        model,
        messages,
        max_tokens: 400,
      }, fetchImpl, timeoutMs);
      const text = extractCompatibleText(result);
      recordMetric(true, {
        model,
        outputChars: text.length,
        promptTokens: result?.usage?.prompt_tokens ?? null,
        completionTokens: result?.usage?.completion_tokens ?? null,
        totalTokens: result?.usage?.total_tokens ?? null,
      });
      return text;
    } catch (error) {
      recordMetric(false, { model, status: error?.status || null });
      throw error;
    }
  }
  if (provider === 'wakafy') {
    try {
      const config = resolveWakafyConfig(env);
      const result = await fetchJson(config, config.aiPath, {
        fetchImpl,
        timeoutMs,
        method: 'POST',
        body: { messages, model: config.aiModel },
        retries: 2,
      });
      if (typeof result?.text !== 'string' || !result.text.trim()) throw new AIProviderError('Wakafy no devolvió texto.');
      const text = result.text.trim().slice(0, MAX_OUTPUT_CHARS);
      recordMetric(true, { model: config.aiModel, outputChars: text.length });
      return text;
    } catch (error) {
      recordMetric(false, { status: error?.status || null });
      if (error instanceof WakafyError) throw new AIProviderError(error.message, error.status);
      throw error;
    }
  }
  throw new AIProviderError(`Proveedor de IA no soportado: ${provider}.`);
}

module.exports = {
  AIProviderError,
  askAI,
  extractCompatibleText,
  runWithAiContext,
  subscribeAiMetrics,
  MAX_BODY_BYTES,
  MAX_OUTPUT_CHARS,
};
