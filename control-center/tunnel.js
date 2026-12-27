'use strict';

// Acceso remoto con Cloudflare Tunnel. Apagado por defecto: solo se enciende cuando el
// propietario lo pide desde el panel. No abre puertos en el router; cloudflared crea una
// conexión saliente y Cloudflare publica una dirección https.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('../config/paths');
const { resolveExecutable } = require('../utils/externalTools');
const logger = require('../utils/logger');

const QUICK_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const RETRY_MS = [5000, 15_000, 60_000, 5 * 60_000];

function resolveCloudflared(env = process.env) {
  const local = resolveExecutable('cloudflared', 'CLOUDFLARED_PATH', { env });
  if (path.isAbsolute(local) || process.platform !== 'win32') return local;
  const installed = [env['ProgramFiles(x86)'], env.ProgramFiles].filter(Boolean)
    .map(dir => path.join(dir, 'cloudflared', 'cloudflared.exe')).find(file => fs.existsSync(file));
  return installed || local;
}

function createTunnelService({ env = process.env, spawnImpl = spawn, execFileImpl = execFile, onChange = () => {} } = {}) {
  const state = { phase: 'off', url: null, error: null, since: Date.now(), mode: null, version: null, installed: null };
  let child = null;
  let timer = null;
  let failures = 0;
  let wanted = null;

  function set(phase, extra = {}) {
    if (state.phase !== phase) state.since = Date.now();
    Object.assign(state, { phase }, extra);
    onChange(status());
  }

  function status() {
    return { ...state, active: state.phase === 'online' || state.phase === 'starting', tokenConfigured: Boolean(env.CLOUDFLARE_TUNNEL_TOKEN), publicUrl: env.CLOUDFLARE_PUBLIC_URL || null };
  }

  function detect() {
    return new Promise(resolve => {
      execFileImpl(resolveCloudflared(env), ['--version'], { timeout: 8000, windowsHide: true }, (error, stdout) => {
        state.installed = !error;
        state.version = error ? null : String(stdout).match(/\d+\.\d+\.\d+/)?.[0] || 'instalado';
        resolve(state.installed);
      });
    });
  }

  function launch() {
    const token = String(env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
    const local = `${wanted.protocol}://127.0.0.1:${wanted.port}`;
    const args = ['tunnel', '--no-autoupdate'];
    if (token) args.push('run');
    else args.push('--url', local, ...(wanted.protocol === 'https' ? ['--no-tls-verify'] : []));
    // El token viaja por el entorno: en los argumentos lo vería cualquier programa del equipo.
    const { CLOUDFLARE_TUNNEL_TOKEN, GROQ_API_KEY, OPENAI_API_KEY, WAKAFY_API_KEY, SHADOW_PANEL_PASSWORD, ...safeEnv } = env;
    set('starting', { url: null, error: null, mode: token ? 'fijo' : 'temporal' });
    const own = spawnImpl(resolveCloudflared(env), args, {
      cwd: ROOT, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      env: token ? { ...safeEnv, TUNNEL_TOKEN: token } : safeEnv,
    });
    child = own;
    let tail = '';
    own.stderr?.setEncoding?.('utf8');
    own.stderr?.on('data', chunk => {
      tail = (tail + chunk).slice(-4000);
      const url = token ? null : tail.match(QUICK_URL)?.[0];
      if (url && !/api\.trycloudflare/i.test(url)) state.url = url;
      if (state.phase === 'starting' && /Registered tunnel connection/i.test(tail)) {
        failures = 0;
        set('online', { url: token ? (env.CLOUDFLARE_PUBLIC_URL || null) : state.url, error: null });
        logger.info('[túnel] Acceso remoto por Cloudflare activo.');
      }
    });
    const ended = message => {
      if (child !== own) return;
      child = null;
      if (!wanted) return;
      const reason = /ERR\s+(.+)/.exec(tail)?.[1]?.slice(0, 200) || message;
      const delay = RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)];
      set('error', { url: null, error: `${reason}. Reintento en ${Math.round(delay / 1000)} s.` });
      logger.warn(`[túnel] cloudflared se cerró: ${reason}`);
      timer = setTimeout(launch, delay);
      timer.unref?.();
    };
    own.on('error', error => ended(error.code === 'ENOENT' ? 'cloudflared no está instalado' : error.message));
    own.on('exit', code => ended(`cloudflared terminó con código ${code}`));
  }

  async function start({ port, protocol = 'http' }) {
    if (wanted) return status();
    if (!await detect()) {
      set('off', { error: 'cloudflared no está instalado en este equipo.' });
      throw new Error('cloudflared no está instalado. Instálalo con: winget install --id Cloudflare.cloudflared');
    }
    wanted = { port, protocol };
    failures = 0;
    launch();
    return status();
  }

  function stop() {
    wanted = null;
    clearTimeout(timer);
    const running = child;
    child = null;
    try { running?.kill(); } catch {}
    set('off', { url: null, error: null, mode: null });
    return status();
  }

  return { status, detect, start, stop };
}

module.exports = { createTunnelService, resolveCloudflared };
