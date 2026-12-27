'use strict';

const { downloadService, DownloadError } = require('./downloadService');

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_RESULT_BYTES = 25 * 1024 * 1024;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36';

function parseSession(html) {
  const configText = html.match(/ilovepdfConfig = (\{.*?\});/s)?.[1];
  const taskId = html.match(/ilovepdfConfig\.taskId = '([^']+)'/)?.[1];
  if (!configText || !taskId) throw new DownloadError('iLoveIMG no entregó una sesión válida de mejora.');
  let config;
  try { config = JSON.parse(configText); } catch { throw new DownloadError('La configuración de iLoveIMG no es JSON válido.'); }
  const server = config?.servers?.[0];
  if (typeof config?.token !== 'string' || !config.token || typeof server !== 'string' || !server) {
    throw new DownloadError('La sesión de iLoveIMG no contiene los campos requeridos.');
  }
  const host = server.includes('.iloveimg.com') ? server : `${server}.iloveimg.com`;
  if (!/^[a-z0-9.-]+\.iloveimg\.com$/i.test(host)) throw new DownloadError('iLoveIMG devolvió un servidor no permitido.');
  return { token: config.token, host, taskId };
}

function createHDService({ fetchPublic = downloadService.fetchPublic } = {}) {
  return {
    async upscale(buffer, { mime = 'image/png', scale = 2 } = {}) {
      if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_IMAGE_BYTES) {
        throw new DownloadError('La imagen debe pesar menos de 15 MB.');
      }
      if (!/^image\/(?:png|jpeg|webp)$/i.test(mime)) throw new DownloadError('Solo puedo mejorar imágenes PNG, JPEG o WebP.');
      if (![2, 4].includes(scale)) throw new DownloadError('El factor de mejora debe ser 2x o 4x.');

      const sessionResponse = await fetchPublic('https://www.iloveimg.com/upscale-image', {
        headers: { 'user-agent': USER_AGENT },
      }, 3 * 1024 * 1024);
      const session = parseSession(sessionResponse.buffer.toString('utf8'));
      const base = `https://${session.host}`;

      const uploadForm = new FormData();
      uploadForm.append('task', session.taskId);
      uploadForm.append('preview', '1');
      uploadForm.append('pdfinfo', '0');
      uploadForm.append('pdfforms', '0');
      uploadForm.append('pdfresetforms', '0');
      uploadForm.append('v', '7054aee');
      uploadForm.append('file', new Blob([buffer], { type: mime }), 'photo.png');
      const upload = await fetchPublic(`${base}/v1/upload`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.token}`,
          origin: 'https://www.iloveimg.com',
          referer: 'https://www.iloveimg.com/',
          'user-agent': USER_AGENT,
        },
        body: uploadForm,
      }, 2 * 1024 * 1024);
      let uploadResult;
      try { uploadResult = JSON.parse(upload.buffer.toString('utf8')); } catch {
        throw new DownloadError(`iLoveIMG no aceptó la imagen (HTTP ${upload.response.status}).`);
      }
      if (!uploadResult.server_filename) throw new DownloadError('iLoveIMG no devolvió el nombre del archivo procesado.');

      const processForm = new FormData();
      processForm.append('task', session.taskId);
      processForm.append('server_filename', uploadResult.server_filename);
      processForm.append('scale', String(scale));
      const result = await fetchPublic(`${base}/v1/upscale`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.token}`,
          origin: 'https://www.iloveimg.com',
          referer: 'https://www.iloveimg.com/',
          'user-agent': USER_AGENT,
        },
        body: processForm,
      }, MAX_RESULT_BYTES);
      const resultMime = result.response.headers?.get?.('content-type')?.split(';')[0]?.toLowerCase() || '';
      if (!resultMime.startsWith('image/') || !result.buffer.length) throw new DownloadError('iLoveIMG no devolvió una imagen válida.');
      return { buffer: result.buffer, mime: resultMime };
    },
  };
}

const hdService = createHDService();

module.exports = { createHDService, hdService, parseSession, MAX_IMAGE_BYTES, MAX_RESULT_BYTES };
