'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { integrationStore } = require('../config/integration');
const { setEnvValue } = require('../scripts/set-env-value');
const { resolveWakafyConfig, fetchJson } = require('../services/wakafyClient');
const { resolveFfmpegPath, resolveFfprobePath } = require('../utils/ffmpegBin');
const { resolveYtDlpPath, resolveInstaloaderPath } = require('../utils/externalTools');
const { redactText } = require('./security');

const { ENV_FILE } = require('../config/paths');

function validateHttpsUrl(value, label) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error(`${label} no es una URL válida.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`${label} debe usar HTTPS sin credenciales embebidas.`);
  }
  return url.toString().replace(/\/$/, '');
}

function maskStatus(value) {
  const clean = String(value || '').trim();
  if (!clean) return { configured: false, label: 'no configurada' };
  return { configured: true, label: 'configurada (oculta)' };
}

function checkBin(executable, args = ['-version']) {
  return new Promise(resolve => {
    execFile(executable, args, { timeout: 15_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) return resolve({ available: false, version: null });
      const line = `${stdout || ''}${stderr || ''}`.trim().split(/\r?\n/)[0] || 'disponible';
      return resolve({ available: true, version: line.slice(0, 80) });
    });
  });
}

// Ajustes numéricos de la IA: [campo del panel, variable, mínimo, máximo, valor inicial]
const AI_NUMBERS = [
  ['timeoutSeconds', 'AI_TIMEOUT_SECONDS', 5, 120, 60],
  ['maxOutputTokens', 'AI_MAX_OUTPUT_TOKENS', 128, 8192, 2048],
  ['memoryTurns', 'AI_MEMORY_TURNS', 1, 20, 6],
  ['userDailyLimit', 'AI_USER_DAILY_LIMIT', 0, 10_000, 0],
  ['totalDailyLimit', 'AI_TOTAL_DAILY_LIMIT', 0, 100_000, 0],
];

function createProviderService({
  env = process.env,
  envFile = ENV_FILE,
  store = integrationStore,
  fetchImpl = globalThis.fetch,
} = {}) {
  function getState() {
    const cfg = store.get();
    const groqKey = maskStatus(env.GROQ_API_KEY);
    const wakafyKey = maskStatus(env.WAKAFY_API_KEY);
    const openaiKey = maskStatus(env.OPENAI_API_KEY);
    return {
      ai: {
        active: cfg.providers?.ai || 'groq',
        supported: ['groq', 'wakafy', 'openai-compatible'],
        groq: {
          baseUrl: env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
          model: env.GROQ_MODEL || '',
          apiKeyConfigured: groqKey.configured,
          apiKeyStatus: groqKey.label,
        },
        openaiCompatible: {
          baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
          model: env.OPENAI_MODEL || 'gpt-4o-mini',
          apiKeyConfigured: openaiKey.configured,
          apiKeyStatus: openaiKey.label,
        },
        wakafy: {
          baseUrl: env.WAKAFY_BASE_URL || env.WAKAFY_BASE || 'https://api.wakafy.store',
          aiPath: env.WAKAFY_AI_PATH || '/v1/ext/salsabytes/gpt-6',
          aiModel: env.WAKAFY_AI_MODEL || 'gpt-6',
          apiKeyConfigured: wakafyKey.configured,
          apiKeyStatus: wakafyKey.configured ? 'clave personal configurada (oculta)' : 'clave pública compartida',
        },
      },
      behavior: {
        fallback: env.AI_FALLBACK || 'auto',
        groqFallbackModels: env.GROQ_FALLBACK_MODELS || '',
        ...Object.fromEntries(AI_NUMBERS.map(([field, name, , , initial]) => [field, env[name] === undefined || env[name] === '' ? initial : Number(env[name])])),
      },
      downloads: {
        active: cfg.providers?.downloads || 'wakafy',
        supported: ['wakafy'],
        maxBytes: Number(env.DOWNLOAD_MAX_BYTES) || 50 * 1024 * 1024,
      },
      images: {
        hd: { provider: 'iloveimg', apiKeyRequired: false },
      },
    };
  }

  async function fetchGroqModels() {
    const key = String(env.GROQ_API_KEY || '').trim();
    if (!key) throw new Error('GROQ_API_KEY no está configurada.');
    const base = validateHttpsUrl(env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', 'GROQ_BASE_URL');
    const started = Date.now();
    const response = await fetchImpl(`${base}/models`, {
      method: 'GET',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      throw new Error(`Groq respondió HTTP ${response.status} al listar modelos.`);
    }
    const json = await response.json();
    const models = Array.isArray(json?.data) ? json.data.map(m => m?.id).filter(Boolean).sort() : [];
    return {
      models,
      currentModel: env.GROQ_MODEL || '',
      latencyMs,
      rateLimit: {
        remainingRequests: response.headers?.get?.('x-ratelimit-remaining-requests') || null,
        remainingTokens: response.headers?.get?.('x-ratelimit-remaining-tokens') || null,
      },
    };
  }

  async function testConnection(kind) {
    const started = Date.now();
    if (kind === 'groq') {
      const result = await fetchGroqModels();
      return {
        provider: 'groq',
        ok: true,
        latencyMs: result.latencyMs,
        detail: `${result.models.length} modelos activos disponibles.`,
        rateLimit: result.rateLimit,
      };
    }
    if (kind === 'wakafy') {
      const config = resolveWakafyConfig(env);
      const health = await fetchImpl(`${config.base.origin}/healthz`, {
        headers: { 'user-agent': 'BOT-SHADOW-ControlCenter/1.0' },
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      let account = null;
      let authOk = false;
      try {
        account = await fetchJson(config, '/v1/auth/me', { fetchImpl, timeoutMs: 12_000, retries: 0 });
        authOk = true;
      } catch (err) {
        account = { error: redactText(err.message) };
      }
      return {
        provider: 'wakafy',
        ok: health.ok && authOk,
        latencyMs: Date.now() - started,
        httpStatus: health.status,
        detail: authOk
          ? `Salud HTTP ${health.status}. Cuenta: ${account.display_name || account.plan || 'autenticada'}.`
          : `Salud HTTP ${health.status}. Auth: ${account?.error || 'no disponible'}.`,
      };
    }
    if (kind === 'openai-compatible') {
      const base = validateHttpsUrl(env.OPENAI_BASE_URL || 'https://api.openai.com/v1', 'OPENAI_BASE_URL');
      const key = String(env.OPENAI_API_KEY || '').trim();
      const headers = key ? { authorization: `Bearer ${key}` } : {};
      const res = await fetchImpl(`${base}/models`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(12_000),
        redirect: 'error',
      });
      return {
        provider: 'openai-compatible',
        ok: res.ok,
        latencyMs: Date.now() - started,
        httpStatus: res.status,
        detail: res.ok ? `Endpoint respondió HTTP ${res.status}.` : `El endpoint respondió HTTP ${res.status}.`,
      };
    }
    if (kind === 'iloveimg') {
      const res = await fetchImpl('https://www.iloveimg.com/upscale-image', {
        method: 'HEAD',
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      return {
        provider: 'iloveimg',
        ok: res.ok,
        latencyMs: Date.now() - started,
        httpStatus: res.status,
        detail: res.ok ? 'iLoveIMG accesible.' : `iLoveIMG respondió HTTP ${res.status}.`,
      };
    }
    if (kind === 'media-tools') {
      return {
        provider: 'media-tools',
        ok: true,
        latencyMs: Date.now() - started,
        tools: {
          ffmpeg: await checkBin(resolveFfmpegPath(env)),
          ffprobe: await checkBin(resolveFfprobePath(env)),
          ytDlp: await checkBin(resolveYtDlpPath({ env }), ['--version']),
          instaloader: await checkBin(resolveInstaloaderPath({ env }), ['--version']),
        },
      };
    }
    throw new Error(`Proveedor desconocido: ${kind}`);
  }

  function ensureEnvExists() {
    if (fs.existsSync(envFile)) return;
    const example = path.join(path.dirname(envFile), '.env.example');
    if (fs.existsSync(example)) {
      fs.copyFileSync(example, envFile);
    } else {
      fs.writeFileSync(envFile, '', { mode: 0o600 });
    }
  }

  function backupEnvFile() {
    if (!fs.existsSync(envFile)) return null;
    const dir = path.join(path.dirname(envFile), 'backups', 'env');
    fs.mkdirSync(dir, { recursive: true });
    const backup = path.join(dir, `.env.bak-${Date.now()}`);
    fs.copyFileSync(envFile, backup);
    // Cada copia contiene claves: se conservan solo las diez últimas.
    for (const old of fs.readdirSync(dir).filter(name => name.startsWith('.env.bak-')).sort().slice(0, -10)) fs.unlinkSync(path.join(dir, old));
    return backup;
  }

  function updateEnvSafe(name, value) {
    ensureEnvExists();
    setEnvValue(envFile, name, value);
    env[name] = value;
  }

  function updateTunnel({ token, publicUrl } = {}) {
    const updates = [];
    if (typeof token === 'string' && token.trim()) {
      if (!/^[A-Za-z0-9_=-]{50,1000}$/.test(token.trim())) throw new Error('El token del túnel no tiene el formato de Cloudflare.');
      updates.push(['CLOUDFLARE_TUNNEL_TOKEN', token.trim()]);
    }
    if (typeof publicUrl === 'string' && publicUrl.trim()) updates.push(['CLOUDFLARE_PUBLIC_URL', validateHttpsUrl(publicUrl, 'La dirección pública')]);
    if (!updates.length) throw new Error('No hay cambios que guardar.');
    backupEnvFile();
    for (const [name, value] of updates) updateEnvSafe(name, value);
  }

  function updateConfig(payload = {}) {
    const envUpdates = [];
    if (payload.groqBaseUrl !== undefined && String(payload.groqBaseUrl).trim()) {
      envUpdates.push(['GROQ_BASE_URL', validateHttpsUrl(payload.groqBaseUrl, 'GROQ_BASE_URL')]);
    }
    if (payload.groqModel !== undefined && String(payload.groqModel).trim()) {
      const model = String(payload.groqModel).trim();
      if (!/^[A-Za-z0-9._:/-]{2,120}$/.test(model)) throw new Error('Nombre de modelo Groq inválido.');
      envUpdates.push(['GROQ_MODEL', model]);
    }
    if (payload.openaiBaseUrl !== undefined && String(payload.openaiBaseUrl).trim()) {
      envUpdates.push(['OPENAI_BASE_URL', validateHttpsUrl(payload.openaiBaseUrl, 'OPENAI_BASE_URL')]);
    }
    if (payload.openaiModel !== undefined && String(payload.openaiModel).trim()) {
      envUpdates.push(['OPENAI_MODEL', String(payload.openaiModel).trim().slice(0, 120)]);
    }
    if (payload.wakafyBaseUrl !== undefined && String(payload.wakafyBaseUrl).trim()) {
      envUpdates.push(['WAKAFY_BASE_URL', validateHttpsUrl(payload.wakafyBaseUrl, 'WAKAFY_BASE_URL')]);
    }
    if (payload.wakafyAiPath !== undefined && String(payload.wakafyAiPath).trim()) {
      const p = String(payload.wakafyAiPath).trim();
      if (!p.startsWith('/') || p.startsWith('//')) throw new Error('WAKAFY_AI_PATH debe empezar con "/".');
      envUpdates.push(['WAKAFY_AI_PATH', p]);
    }
    if (payload.wakafyAiModel !== undefined && String(payload.wakafyAiModel).trim()) {
      envUpdates.push(['WAKAFY_AI_MODEL', String(payload.wakafyAiModel).trim().slice(0, 120)]);
    }

    for (const [field, name, min, max] of AI_NUMBERS) {
      if (payload[field] === undefined || payload[field] === '') continue;
      const value = Number(payload[field]);
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${field} debe estar entre ${min} y ${max}.`);
      envUpdates.push([name, String(value)]);
    }
    if (payload.fallback !== undefined) {
      const value = String(payload.fallback).trim().toLowerCase();
      if (!/^(?:off|auto|(?:groq|wakafy|openai-compatible)(?:,(?:groq|wakafy|openai-compatible))*)$/.test(value)) throw new Error('El respaldo debe ser auto, off o una lista de proveedores.');
      envUpdates.push(['AI_FALLBACK', value]);
    }
    if (payload.groqFallbackModels !== undefined) {
      const models = String(payload.groqFallbackModels).split(',').map(item => item.trim()).filter(Boolean);
      if (models.some(model => !/^[A-Za-z0-9._:/-]{2,120}$/.test(model))) throw new Error('Hay un modelo de respaldo con un nombre inválido.');
      envUpdates.push(['GROQ_FALLBACK_MODELS', models.join(',') || ' ']);
    }

    for (const [field, envKey] of [
      ['groqApiKey', 'GROQ_API_KEY'],
      ['wakafyApiKey', 'WAKAFY_API_KEY'],
      ['openaiApiKey', 'OPENAI_API_KEY'],
    ]) {
      const raw = payload[field];
      if (typeof raw === 'string' && raw.trim() && !raw.includes('[redacted]') && !raw.includes('oculta')) {
        if (/[\r\n"\\]/.test(raw.trim())) throw new Error('La clave contiene caracteres no permitidos.');
        envUpdates.push([envKey, raw.trim()]);
      }
    }

    if (payload.aiProvider !== undefined) {
      const ai = String(payload.aiProvider).toLowerCase();
      if (!['groq', 'wakafy', 'openai-compatible'].includes(ai)) {
        throw new Error('Proveedor de IA inválido.');
      }
      store.update(cfg => { cfg.providers.ai = ai; }, { source: 'panel' });
      envUpdates.push(['AI_PROVIDER', ai]);
    }

    if (payload.downloadProvider !== undefined) {
      const dl = String(payload.downloadProvider).toLowerCase();
      if (dl !== 'wakafy') throw new Error('Proveedor de descargas inválido.');
      store.update(cfg => { cfg.providers.downloads = dl; });
    }

    if (envUpdates.length) {
      backupEnvFile();
      for (const [k, v] of envUpdates) updateEnvSafe(k, v);
    }

    return getState();
  }

  return {
    getState,
    fetchGroqModels,
    testConnection,
    updateConfig,
    updateTunnel,
  };
}

module.exports = { createProviderService, validateHttpsUrl };
