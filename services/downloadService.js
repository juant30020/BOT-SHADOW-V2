'use strict';

const crypto = require('crypto');
const dns = require('dns').promises;
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const net = require('net');
const { TEMP_DIR } = require('../config/paths');
const logger = require('../utils/logger');
const { resolveFfmpegPath } = require('../utils/ffmpegBin');
const { resolveYtDlpPath } = require('../utils/externalTools');
const { resolveWakafyConfig, headers: wakafyHeaders } = require('./wakafyClient');

const MAX_FILE_BYTES = Math.max(1024 * 1024, Math.min(Number(process.env.DOWNLOAD_MAX_BYTES) || 50 * 1024 * 1024, 50 * 1024 * 1024));
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_WAITING = 12;
const ROUTES = {
  instagram: '/v1/media/igdl',
  facebook: '/v1/media/fbdl',
  twitter: '/v1/media/xdl',
  pinterest: '/v1/media/pindl',
};
const URL_HOSTS = {
  youtube: ['youtube.com', 'youtu.be', 'music.youtube.com'],
  spotify: ['spotify.com', 'spotify.link'],
  soundcloud: ['soundcloud.com', 'on.soundcloud.com'],
  tiktok: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
  instagram: ['instagram.com', 'instagr.am'],
  facebook: ['facebook.com', 'fb.watch', 'fb.com'],
  pinterest: ['pinterest.com', 'pin.it'],
  twitter: ['x.com', 'twitter.com', 't.co'],
};

const PLATFORM_LABELS = { instagram: 'Instagram', facebook: 'Facebook', twitter: 'X (Twitter)', pinterest: 'Pinterest', tiktok: 'TikTok', soundcloud: 'SoundCloud', spotify: 'Spotify', youtube: 'YouTube' };

class DownloadError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'DownloadError';
    this.status = status;
    this.userMsg = message;
  }
}

const OWNER_CHECK = 'El propietario del bot puede revisarlo en el panel.';
/** Traduce el motivo técnico (que queda en el registro) a algo que cualquier persona entienda. */
function downloadErrorText(error) {
  const text = String(error?.userMsg || error?.message || '');
  const status = Number(error?.status) || 0;
  if (status === 413 || /excede el límite/i.test(text)) return `El archivo pesa demasiado: el máximo es ${Math.round(MAX_FILE_BYTES / 1048576)} MB. Prueba con uno más corto.`;
  if (/^El proveedor respondió HTTP/.test(text)) {
    if (status === 401 || status === 403) return `El servicio de descargas no aceptó al bot. ${OWNER_CHECK}`;
    if (status === 404 || status === 410) return 'Ese contenido ya no existe o el enlace está mal copiado.';
    if (status === 429) return 'El servicio de descargas está saturado. Espera unos minutos e inténtalo de nuevo.';
    if (status >= 500) return 'El servicio de descargas está fallando ahora mismo. Inténtalo más tarde.';
    return 'El servicio no pudo con ese contenido. Comprueba que sea público y que el enlace esté completo.';
  }
  if (/yt-dlp\. Instálalo/i.test(text)) return `Falta una herramienta para buscar por nombre. Prueba con un enlace. ${OWNER_CHECK}`;
  if (/tiempo máximo/i.test(text)) return 'La descarga tardó demasiado. Inténtalo de nuevo o prueba con algo más corto.';
  if (/Falló la conexión|resolver el host/i.test(text)) return 'No hubo conexión con el servicio de descargas. Inténtalo de nuevo en un momento.';
  if (/WAKAFY|HTTPS|host|red privada|redirecci|metadatos|identificador de API|pista progresiva|proveedor (?:devolvió|no devolvió)|devolvió una (?:respuesta|URL)|no devolvió una URL/i.test(text)) {
    return 'El servicio de descargas no entregó un archivo válido. Inténtalo más tarde o con otro enlace.';
  }
  return error instanceof DownloadError ? text : 'Algo falló durante la descarga. Inténtalo de nuevo en un momento.';
}

class DownloadQueue {
  constructor({ concurrency = 2, maxWaiting = MAX_WAITING } = {}) {
    this.concurrency = concurrency;
    this.maxWaiting = maxWaiting;
    this.active = 0;
    this.waiting = [];
    this.jobs = new Map();
  }

  run(key, task) {
    if (this.jobs.has(key)) return this.jobs.get(key);
    if (this.waiting.length >= this.maxWaiting && this.active >= this.concurrency) {
      return Promise.reject(new DownloadError('Hay demasiadas descargas en espera. Inténtalo en unos minutos.'));
    }
    let resolveJob;
    let rejectJob;
    const promise = new Promise((resolve, reject) => {
      resolveJob = resolve;
      rejectJob = reject;
    });
    this.jobs.set(key, promise);
    this.waiting.push({ key, task, resolve: resolveJob, reject: rejectJob });
    this.pump();
    return promise;
  }

  pump() {
    while (this.active < this.concurrency && this.waiting.length) {
      const item = this.waiting.shift();
      this.active++;
      Promise.resolve()
        .then(item.task)
        .then(item.resolve, item.reject)
        .finally(() => {
          this.active--;
          this.jobs.delete(item.key);
          this.pump();
        });
    }
  }
}

function isPublicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 255 && b === 255));
  }
  if (version === 6) {
    const value = address.toLowerCase();
    if (value.startsWith('::ffff:')) return isPublicAddress(value.slice(7));
    return !(value === '::' || value === '::1' || value.startsWith('fc') || value.startsWith('fd')
      || /^fe[89ab]/.test(value) || value.startsWith('ff') || value.startsWith('2001:db8:'));
  }
  return false;
}

function parseHttpsUrl(value, label = 'URL') {
  let url;
  try { url = new URL(value); } catch { throw new DownloadError(`${label} no es válido.`); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw new DownloadError(`${label} debe ser HTTPS y no puede contener credenciales ni puertos personalizados.`);
  }
  if (!url.hostname || url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || url.hostname.endsWith('.local')) {
    throw new DownloadError(`${label} apunta a un host no público.`);
  }
  return url;
}

async function assertPublicHost(url, lookup = dns.lookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new DownloadError('El proveedor devolvió un host de red privada.');
    return;
  }
  let addresses;
  // Un DNS que falla un instante era la causa principal de las descargas perdidas.
  for (let attempt = 0; !addresses; attempt++) {
    try { addresses = await lookup(host, { all: true, verbatim: true }); } catch (error) {
      if (attempt === 2 || error?.code === 'ENOTFOUND' && attempt === 1) {
        throw new DownloadError('No se pudo resolver el host del contenido. Revisa la conexión a internet del bot.');
      }
      await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) {
    throw new DownloadError('El host del contenido no es público.');
  }
}

function readBody(response, maxBytes, onProgress) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new DownloadError('El archivo excede el límite permitido.', 413);
  if (response.body?.getReader) {
    return (async () => {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            throw new DownloadError('El archivo excede el límite permitido.', 413);
          }
          onProgress?.({ bytes: total, totalBytes: Number.isFinite(declared) ? declared : 0, progress: Number.isFinite(declared) && declared > 0 ? Math.min(90, 55 + Math.round((total / declared) * 35)) : 65 });
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock?.();
      }
      return Buffer.concat(chunks, total);
    })();
  }
  return response.arrayBuffer().then(buffer => {
    if (buffer.byteLength > maxBytes) throw new DownloadError('El archivo excede el límite permitido.', 413);
    onProgress?.({ bytes: buffer.byteLength, totalBytes: buffer.byteLength, progress: 90 });
    return Buffer.from(buffer);
  });
}

function retryable(error) {
  return !error.status || error.status === 408 || error.status === 429 || error.status >= 500;
}

function extractTitle(response, fallback) {
  const headerTitle = response.headers?.get?.('x-media-title');
  if (headerTitle) return headerTitle.slice(0, 200);
  const disposition = response.headers?.get?.('content-disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200); } catch {}
  }
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  return plain ? plain.replace(/[\\/:*?"<>|]/g, '_').slice(0, 200) : String(fallback).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200);
}

function identifyPlatform(input) {
  let url;
  try { url = new URL(input); } catch { return null; }
  const host = url.hostname.toLowerCase();
  for (const [platform, roots] of Object.entries(URL_HOSTS)) {
    if (roots.some(root => host === root || host.endsWith(`.${root}`))) return platform;
  }
  return null;
}

function canonicalYoutubeUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const videoId = host === 'youtu.be'
      ? url.pathname.split('/').filter(Boolean)[0]
      : (host === 'youtube.com' || host.endsWith('.youtube.com'))
        ? url.searchParams.get('v')
        : null;
    return videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}` : null;
  } catch {
    return null;
  }
}

function runYtDlpSearch(query, { env = process.env, execFileImpl = execFile } = {}) {
  const clean = String(query || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!clean) return Promise.reject(new DownloadError('Escribe el nombre de una canción o video.'));
  return new Promise((resolve, reject) => {
    const executable = resolveYtDlpPath({ env });
    const args = [
      '--no-warnings', '--no-playlist', '--skip-download', '--dump-single-json',
      '--no-progress', `ytsearch1:${clean}`,
    ];
    execFileImpl(executable, args, {
      timeout: 30_000,
      maxBuffer: MAX_RESPONSE_BYTES,
      windowsHide: true,
    }, (error, stdout) => {
      if (error) {
        if (error.code === 'ENOENT') return reject(new DownloadError('Falta yt-dlp. Instálalo o configura YTDLP_PATH para habilitar búsqueda por nombre.'));
        return reject(new DownloadError('YouTube no respondió a la búsqueda. Inténtalo de nuevo.'));
      }
      let result;
      try { result = JSON.parse(stdout); } catch { return reject(new DownloadError('yt-dlp devolvió metadatos inválidos.')); }
      const entry = Array.isArray(result?.entries) ? result.entries.find(item => item?.id) : result;
      if (!entry?.id) return reject(new DownloadError('No encontré nada en YouTube con ese nombre. Prueba a añadir el artista.'));
      const url = entry.webpage_url || `https://www.youtube.com/watch?v=${encodeURIComponent(entry.id)}`;
      resolve({ url, title: String(entry.title || clean).slice(0, 200) });
    });
  });
}

/** Respaldo local: baja el video o el audio con el yt-dlp ya instalado cuando el proveedor falla. */
async function runYtDlpDownload(url, format, { env = process.env, maxBytes = MAX_FILE_BYTES, execFileImpl = execFile, selector = 'b[ext=mp4][height<=720]/bv*[ext=mp4][height<=720]+ba[ext=m4a]/b[height<=720]' } = {}) {
  await fs.promises.mkdir(TEMP_DIR, { recursive: true });
  const base = path.join(TEMP_DIR, `yt-${crypto.randomUUID()}`);
  const ffmpeg = resolveFfmpegPath(env);
  const args = [
    '--no-warnings', '--no-playlist', '--no-progress', '--no-part', '--max-filesize', String(maxBytes),
    ...(path.isAbsolute(ffmpeg) ? ['--ffmpeg-location', ffmpeg] : []),
    ...(format === 'mp3'
      ? ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '192K']
      : ['-f', selector, '--merge-output-format', 'mp4']),
    '-o', `${base}.%(ext)s`, '--', url,
  ];
  const file = `${base}.${format}`;
  try {
    await new Promise((resolve, reject) => {
      execFileImpl(resolveYtDlpPath({ env }), args, { timeout: 180_000, maxBuffer: MAX_RESPONSE_BYTES, windowsHide: true },
        error => (error ? reject(error) : resolve()));
    });
    const { size } = await fs.promises.stat(file);
    if (size > maxBytes) throw new DownloadError('El archivo excede el límite permitido.', 413);
    return await fs.promises.readFile(file);
  } finally {
    const name = path.basename(base);
    for (const entry of await fs.promises.readdir(TEMP_DIR).catch(() => [])) {
      if (entry.startsWith(name)) await fs.promises.unlink(path.join(TEMP_DIR, entry)).catch(() => {});
    }
  }
}

function createDownloadService({
  env = process.env,
  fetchImpl = globalThis.fetch,
  lookup = dns.lookup,
  queue = new DownloadQueue(),
  youtubeSearch,
  youtubeFallback = fetchImpl === globalThis.fetch ? runYtDlpDownload : null,
  timeoutMs = 120_000,
  maxFileBytes = MAX_FILE_BYTES,
} = {}) {
  const searchYoutube = youtubeSearch || (query => runYtDlpSearch(query, { env }));

  async function fetchWithTimeout(url, options = {}, limit = maxFileBytes, onProgress) {
    const origin = parseHttpsUrl(url);
    await assertPublicHost(origin, lookup);
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();
      try {
        let target = origin;
        let request = options;
        let response = await fetchImpl(target, { ...request, redirect: 'manual', signal: controller.signal });
        // Los CDN redirigen a menudo. Cada salto se valida igual que la primera dirección.
        for (let hop = 0; [301, 302, 303, 307, 308].includes(response.status); hop++) {
          const location = response.headers?.get?.('location');
          if (!location || hop >= 4) throw new DownloadError('El proveedor devolvió una redirección inválida.', 422);
          const next = parseHttpsUrl(new URL(location, target).href, 'La redirección del proveedor');
          await assertPublicHost(next, lookup);
          const { authorization, Authorization, ...safeHeaders } = request.headers || {};
          request = { ...request, headers: next.host === target.host ? request.headers : safeHeaders };
          if (response.status < 307 && request.method && request.method !== 'GET') request = { ...request, method: 'GET', body: undefined };
          await response.body?.cancel?.().catch(() => {});
          target = next;
          response = await fetchImpl(target, { ...request, redirect: 'manual', signal: controller.signal });
        }
        if (!response.ok) {
          const error = new DownloadError(`El proveedor respondió HTTP ${response.status}.`, response.status);
          if (!retryable(error) || attempt === 2) throw error;
          lastError = error;
        } else {
          return { response, buffer: await readBody(response, limit, onProgress) };
        }
      } catch (error) {
        lastError = error instanceof DownloadError
          ? error
          : new DownloadError(error.name === 'AbortError' ? 'La descarga superó el tiempo máximo.' : `Falló la conexión de descarga: ${error.message}`);
        if (lastError.status && !retryable(lastError)) throw lastError;
        if (attempt === 2) throw lastError;
      } finally {
        clearTimeout(timer);
      }
      await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }
    throw lastError || new DownloadError('La descarga falló.');
  }

  function wakafyAuth() {
    return wakafyHeaders(resolveWakafyConfig(env));
  }

  function wakafyUrl(route, params) {
    const config = resolveWakafyConfig(env);
    const url = new URL(route, config.base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  }

  async function downloadYouTube(input, format, onProgress) {
    const key = `youtube:${format}:${String(input).toLowerCase()}`;
    return queue.run(key, async () => {
      onProgress?.({ progress: 12, stage: 'Buscando resultado' });
      const found = identifyPlatform(input) === 'youtube' ? { url: input, title: 'YouTube' } : await searchYoutube(input);
      onProgress?.({ progress: 35, stage: 'Preparando proveedor', title: found.title });
      const headers = wakafyAuth();
      const paths = format === 'mp3'
        ? ['/v1/media/ytmp3', '/v1/media/ytmp3']
        : ['/v1/media/ytmp4', '/v1/media/ytmp4'];
      const queries = [
        { url: found.url, format },
        { url: found.url },
      ];
      const canonicalUrl = canonicalYoutubeUrl(found.url);
      if (canonicalUrl && canonicalUrl !== found.url) queries.push({ url: canonicalUrl, format });
      let result;
      let failure = null;
      for (let index = 0; index < queries.length; index++) {
        const query = queries[index] || queries[queries.length - 1];
        const route = paths[index] || paths[paths.length - 1];
        try {
          result = await fetchWithTimeout(wakafyUrl(route, query), { headers }, maxFileBytes, progress => onProgress?.({ ...progress, stage: 'Descargando archivo', title: found.title }));
          break;
        } catch (error) {
          const canTryCompatibleQuery = error.status === 422 && index < queries.length - 1;
          if (index >= queries.length - 1 || (!canTryCompatibleQuery && error.status && error.status < 500 && error.status !== 429)) {
            failure = error;
            break;
          }
        }
      }
      if (!failure && !result?.buffer?.length) failure = new DownloadError('El proveedor no devolvió un archivo.');
      if (!failure && result.response.headers?.get?.('content-type')?.toLowerCase().includes('application/json')) {
        failure = new DownloadError('El proveedor devolvió un error en lugar del archivo.');
      }
      if (failure) {
        if (!youtubeFallback || failure.status === 413) throw failure;
        onProgress?.({ progress: 55, stage: 'Usando el descargador local', title: found.title });
        let local;
        try { local = await youtubeFallback(canonicalYoutubeUrl(found.url) || found.url, format, { env, maxBytes: maxFileBytes }); } catch (error) {
          logger.warn(`[downloads] También falló el descargador local: ${String(error.stderr || error.message).trim().slice(-200)}`);
          throw error instanceof DownloadError ? error : failure;
        }
        result = { buffer: local, response: { headers: new Headers() } };
      }
      onProgress?.({ progress: 96, stage: 'Archivo descargado', title: found.title, bytes: result.buffer.length, totalBytes: result.buffer.length });
      return [{
        type: format === 'mp3' ? 'audio' : 'video',
        mime: format === 'mp3' ? 'audio/mpeg' : 'video/mp4',
        filename: `${extractTitle(result.response, found.title)}.${format}`,
        title: extractTitle(result.response, found.title),
        buffer: result.buffer,
      }];
    });
  }

  async function downloadSocial(platform, input, onProgress) {
    const route = ROUTES[platform];
    if (!route) throw new DownloadError(`La plataforma ${platform} no está soportada.`);
    const key = `${platform}:${input.toLowerCase()}`;
    return queue.run(key, async () => {
      onProgress?.({ progress: 12, stage: 'Obteniendo metadatos' });
      const requestUrl = wakafyUrl(route, { url: input, direct: '1', meta: '1' });
      const { buffer } = await fetchWithTimeout(requestUrl, { headers: wakafyAuth() }, MAX_RESPONSE_BYTES);
      let metadata;
      try { metadata = JSON.parse(buffer.toString('utf8')); } catch { throw new DownloadError('El proveedor devolvió metadatos inválidos.'); }
      const candidates = Array.isArray(metadata.items)
        ? metadata.items.filter(item => item?.status === 'ok' && typeof item.cdn_url === 'string').map(item => ({ url: item.cdn_url, kind: item.kind }))
        : typeof metadata.direct_url === 'string'
          ? [{ url: metadata.direct_url, kind: metadata.kind }]
          : [];
      const selected = candidates.slice(0, platform === 'pinterest' ? 10 : 5);
      if (!selected.length) throw new DownloadError(metadata.items?.[0]?.reason || metadata.message || 'No encontré fotos ni videos en ese enlace. Comprueba que la publicación sea pública.');
      const title = String(metadata.title || 'contenido').slice(0, 200);
      onProgress?.({ progress: 28, stage: 'Contenido encontrado', title, totalItems: selected.length });
      let total = 0;
      const completed = [];
      let failures = 0;
      for (let index = 0; index < selected.length && total < MAX_TOTAL_BYTES; index++) {
        try {
          const item = selected[index];
          const { response, buffer: content } = await fetchWithTimeout(item.url, {
            headers: { 'user-agent': 'BOT-SHADOW/1.0' },
          }, Math.min(maxFileBytes, MAX_TOTAL_BYTES - total), progress => onProgress?.({ ...progress, progress: Math.min(92, 30 + Math.round((index / selected.length) * 55) + Math.round((progress.progress || 65) / 100 * 12)), stage: 'Descargando contenido', title, item: index + 1, totalItems: selected.length }));
          const mime = response.headers?.get?.('content-type')?.split(';')[0]?.toLowerCase() || '';
          if (!mime.startsWith('video/') && !mime.startsWith('image/') && !mime.startsWith('audio/')) {
            throw new DownloadError('El proveedor devolvió un tipo de archivo no permitido.');
          }
          total += content.length;
          const extension = mime.includes('mp4') ? 'mp4' : mime.includes('webp') ? 'webp' : mime.includes('png') ? 'png' : mime.includes('jpeg') ? 'jpg' : 'bin';
          completed.push({ type: mime.split('/')[0], mime, filename: `${title}-${index + 1}.${extension}`, title, buffer: content });
          onProgress?.({ progress: Math.min(94, 35 + Math.round(((index + 1) / selected.length) * 55)), stage: 'Contenido preparado', title, item: index + 1, totalItems: selected.length, bytes: total });
        } catch {
          failures++;
        }
      }
      if (!completed.length) throw new DownloadError('Encontré la publicación, pero no pude descargar sus archivos. Inténtalo más tarde.');
      completed.failedCount = failures;
      return completed;
    });
  }

  async function downloadTikTok(input, onProgress) {
    const key = `tiktok:${input.toLowerCase()}`;
    return queue.run(key, async () => {
      if (/\/photo\//i.test(input)) throw new DownloadError('Ese TikTok es una galería de fotos. Solo puedo descargar videos.', 422);
      try {
        return await fetchTikTok(input, onProgress);
      } catch (failure) {
        if (!youtubeFallback || failure.status === 413) throw failure;
        onProgress?.({ progress: 40, stage: 'Usando el descargador local', title: 'TikTok' });
        try {
          // Los videos verticales superan 720 de alto: aquí no se filtra por altura.
          const buffer = await youtubeFallback(input, 'mp4', { env, maxBytes: maxFileBytes, selector: 'b[ext=mp4][vcodec^=h264]/b[ext=mp4]/b' });
          return [{ type: 'video', mime: 'video/mp4', title: 'TikTok', filename: 'tiktok.mp4', buffer }];
        } catch (error) {
          if (/\/photo\//i.test(String(error.stderr))) throw new DownloadError('Ese TikTok es una galería de fotos. Solo puedo descargar videos.', 422);
          logger.warn(`[downloads] También falló el descargador local de TikTok: ${String(error.stderr || error.message).trim().slice(-200)}`);
          throw error instanceof DownloadError ? error : failure;
        }
      }
    });
  }

  async function fetchTikTok(input, onProgress) {
    onProgress?.({ progress: 15, stage: 'Obteniendo video' });
    const form = new FormData();
    form.append('url', input);
    const { buffer } = await fetchWithTimeout('https://tiktokdownloaderr.id/api/downloader.php', {
      method: 'POST',
      headers: { referer: 'https://tiktokdownloaderr.id/', 'user-agent': 'BOT-SHADOW/1.0' },
      body: form,
    }, MAX_RESPONSE_BYTES);
    let result;
    try { result = JSON.parse(buffer.toString('utf8')); } catch { throw new DownloadError('El descargador de TikTok devolvió una respuesta inválida.'); }
    if (!result.success || typeof result.video_nowm !== 'string') throw new DownloadError(result.message || 'No se pudo obtener el video de TikTok.');
    onProgress?.({ progress: 35, stage: 'Descargando video', title: result.title || 'TikTok' });
    const { response, buffer: video } = await fetchWithTimeout(result.video_nowm, { headers: { 'user-agent': 'BOT-SHADOW/1.0' } }, maxFileBytes, progress => onProgress?.({ ...progress, stage: 'Descargando video', title: result.title || 'TikTok' }));
    const mime = response.headers?.get?.('content-type')?.split(';')[0] || 'video/mp4';
    if (!mime.startsWith('video/')) throw new DownloadError('El proveedor devolvió un archivo que no es video.');
    return [{ type: 'video', mime, title: String(result.title || 'TikTok').slice(0, 200), filename: 'tiktok.mp4', buffer: video }];
  }

  async function downloadSoundCloud(input, onProgress) {
    const key = `soundcloud:${input.toLowerCase()}`;
    return queue.run(key, async () => {
      onProgress?.({ progress: 10, stage: 'Resolviendo pista' });
      const homepage = await fetchWithTimeout('https://soundcloud.com/', {
        headers: { 'user-agent': 'BOT-SHADOW/1.0' },
      }, MAX_RESPONSE_BYTES);
      const html = homepage.buffer.toString('utf8');
      const clientId = html.match(/apiClient\.id\s*=\s*["']([^"']+)["']/)?.[1];
      if (!clientId) throw new DownloadError('SoundCloud no publicó un identificador de API compatible.');
      const resolve = new URL('https://api-v2.soundcloud.com/resolve');
      resolve.searchParams.set('url', input);
      resolve.searchParams.set('client_id', clientId);
      const resolved = await fetchWithTimeout(resolve, { headers: { 'user-agent': 'BOT-SHADOW/1.0' } }, MAX_RESPONSE_BYTES);
      const track = JSON.parse(resolved.buffer.toString('utf8'));
      if (track.kind !== 'track') throw new DownloadError('De SoundCloud solo puedo descargar canciones sueltas, no listas ni álbumes.');
      const transcodings = track.media?.transcodings || [];
      const transcoding = transcodings.find(item =>
        item.format?.protocol === 'progressive' && /^audio\/(?:mpeg|ogg)/i.test(item.format?.mime_type || ''),
      );
      if (!transcoding?.url) throw new DownloadError('SoundCloud no ofrece una pista progresiva compatible.');
      const transcodeUrl = new URL(transcoding.url);
      transcodeUrl.searchParams.set('client_id', clientId);
      const playback = await fetchWithTimeout(transcodeUrl, { headers: { 'user-agent': 'BOT-SHADOW/1.0' } }, MAX_RESPONSE_BYTES);
      const playbackInfo = JSON.parse(playback.buffer.toString('utf8'));
      if (typeof playbackInfo.url !== 'string') throw new DownloadError('SoundCloud no devolvió una URL de audio.');
      onProgress?.({ progress: 35, stage: 'Descargando audio', title: track.title });
      const { response, buffer } = await fetchWithTimeout(playbackInfo.url, { headers: { 'user-agent': 'BOT-SHADOW/1.0' } }, maxFileBytes, progress => onProgress?.({ ...progress, stage: 'Descargando audio', title: track.title }));
      const mime = response.headers?.get?.('content-type')?.split(';')[0] || 'audio/mpeg';
      if (!mime.startsWith('audio/')) throw new DownloadError('SoundCloud devolvió un archivo que no es audio.');
      return [{ type: 'audio', mime, title: String(track.title || 'SoundCloud').slice(0, 200), filename: 'soundcloud.mp3', buffer }];
    });
  }

  async function spotifyTracks(input) {
    const url = parseHttpsUrl(input, 'Enlace de Spotify');
    const match = url.pathname.match(/^\/(track|album)\/([A-Za-z0-9]+)\/?$/);
    if (!match) throw new DownloadError('De Spotify puedo usar enlaces de canciones y álbumes, no de listas de reproducción.');
    const [, type, id] = match;
    const page = await fetchWithTimeout(`https://open.spotify.com/embed/${type}/${id}`, {
      headers: { 'user-agent': 'BOT-SHADOW/1.0' },
    }, 3 * MAX_RESPONSE_BYTES);
    const html = page.buffer.toString('utf8');
    const script = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    if (!script) throw new DownloadError('Spotify no proporcionó metadatos públicos en su página embed.');
    let data;
    try { data = JSON.parse(script); } catch { throw new DownloadError('Los metadatos públicos de Spotify no son válidos.'); }
    const visited = new Set();
    const findEntity = (value, wanted, depth = 0) => {
      if (!value || typeof value !== 'object' || depth > 30 || visited.has(value)) return null;
      visited.add(value);
      if (typeof value.name === 'string' && typeof value.uri === 'string' && value.uri.includes(wanted)) return value;
      for (const child of Object.values(value)) {
        const found = findEntity(child, wanted, depth + 1);
        if (found) return found;
      }
      return null;
    };
    const entity = findEntity(data, type);
    if (!entity) throw new DownloadError('No se encontró una canción o álbum público de Spotify.');
    if (type === 'track') {
      return [{
        title: String(entity.title || entity.name).slice(0, 200),
        artist: String(entity.artists?.[0]?.name || entity.subtitle || '').slice(0, 150),
      }];
    }
    const items = Array.isArray(entity.trackList) ? entity.trackList : [];
    if (!items.length) throw new DownloadError('Spotify no mostró canciones en este álbum.');
    return items.slice(0, 10).map(item => ({
      title: String(item.title || item.name || '').slice(0, 200),
      artist: String(item.subtitle || item.artists?.[0]?.name || entity.subtitle || '').slice(0, 150),
    })).filter(item => item.title);
  }

  async function downloadSpotify(input, onProgress) {
    const id = input.toLowerCase();
    onProgress?.({ progress: 10, stage: 'Leyendo canciones de Spotify' });
    const tracks = await queue.run(`spotify-meta:${id}`, () => spotifyTracks(input));
    const completed = [];
    let failures = 0;
    for (const track of tracks) {
      try {
        const search = `${track.title} ${track.artist}`.trim();
        onProgress?.({ progress: 15 + Math.round((completed.length / tracks.length) * 70), stage: 'Descargando canción', title: search, item: completed.length + failures + 1, totalItems: tracks.length });
        const files = await downloadYouTube(search, 'mp3', progress => onProgress?.({ ...progress, progress: Math.min(92, 15 + Math.round((completed.length / tracks.length) * 70) + Math.round((progress.progress || 50) * 0.08)), stage: 'Descargando canción', title: search, item: completed.length + failures + 1, totalItems: tracks.length }));
        completed.push({ ...files[0], title: `${track.title}${track.artist ? ` - ${track.artist}` : ''}`.slice(0, 200) });
      } catch {
        failures++;
      }
    }
    if (!completed.length) throw new DownloadError('No encontré el audio de ninguna de esas canciones.');
    completed.failedCount = failures;
    return completed;
  }

  return {
    identifyPlatform,
    queue,
    fetchPublic: fetchWithTimeout,
    async download(command, input, { onProgress } = {}) {
      const value = String(input || '').trim();
      if (!value) throw new DownloadError('Indica un enlace o un nombre para buscar.');
      if (command === 'play' || command === 'ytmp3') {
        if (/^https?:/i.test(value)) {
          parseHttpsUrl(value, 'Enlace');
          if (identifyPlatform(value) !== 'youtube') throw new DownloadError('Este comando acepta enlaces de YouTube o el nombre de lo que buscas.');
        }
        return downloadYouTube(value, 'mp3', onProgress);
      }
      if (command === 'ytmp4') {
        if (/^https?:/i.test(value)) {
          parseHttpsUrl(value, 'Enlace');
          if (identifyPlatform(value) !== 'youtube') throw new DownloadError('Este comando acepta enlaces de YouTube o el nombre de lo que buscas.');
        }
        return downloadYouTube(value, 'mp4', onProgress);
      }
      const platform = command === 'twitter' ? 'twitter' : command;
      if (identifyPlatform(value) !== platform) throw new DownloadError(`Ese enlace no es de ${PLATFORM_LABELS[platform] || platform}. Revísalo o usa el comando de su plataforma.`);
      parseHttpsUrl(value, 'Enlace');
      if (platform === 'tiktok') return downloadTikTok(value, onProgress);
      if (platform === 'soundcloud') return downloadSoundCloud(value, onProgress);
      if (platform === 'spotify') return downloadSpotify(value, onProgress);
      return downloadSocial(platform, value, onProgress);
    },
  };
}

const downloadService = createDownloadService();

module.exports = { downloadErrorText, PLATFORM_LABELS,
  DownloadError,
  DownloadQueue,
  createDownloadService,
  downloadService,
  identifyPlatform,
  canonicalYoutubeUrl,
  isPublicAddress,
  parseHttpsUrl,
  runYtDlpSearch,
  runYtDlpDownload,
};
