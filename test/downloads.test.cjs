'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DownloadQueue, createDownloadService, parseHttpsUrl, runYtDlpSearch } = require('../services/downloadService');

const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];
const jsonResponse = (value) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { 'content-type': 'application/json' },
});

test('YouTube descarga por Wakafy con auth de entorno y búsqueda delegada a yt-dlp adapter', async () => {
  let request;
  const service = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: publicLookup,
    youtubeSearch: async query => ({ url: 'https://www.youtube.com/watch?v=abc123', title: query }),
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return new Response(Buffer.from('audio bytes'), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'x-media-title': 'Track title' },
      });
    },
  });
  const result = await service.download('play', 'artist song');
  assert.equal(result.length, 1);
  assert.equal(result[0].mime, 'audio/mpeg');
  assert.equal(result[0].title, 'Track title');
  assert.equal(request.url.pathname, '/v1/media/ytmp3');
  assert.equal(request.url.searchParams.get('url'), 'https://www.youtube.com/watch?v=abc123');
  assert.equal(request.options.headers.authorization, 'Bearer test-key');
});

test('Wakafy descarga usa acceso compartido cuando no existe una clave personal', async () => {
  let request;
  const service = createDownloadService({
    env: { WAKAFY_BASE: 'https://api.example.test' },
    lookup: publicLookup,
    youtubeSearch: async () => ({ url: 'https://www.youtube.com/watch?v=abc123', title: 'Track' }),
    fetchImpl: async (url, options) => {
      request = { url: new URL(url), options };
      return new Response(Buffer.from('audio bytes'), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      });
    },
  });
  await service.download('play', 'artist song');
  assert.equal(request.url.origin, 'https://api.example.test');
  assert.equal(request.options.headers.authorization, 'Bearer @waka:alpha');
});

test('descargas reportan etapas y progreso sin cambiar la API existente', async () => {
  const progress = [];
  const service = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: publicLookup,
    youtubeSearch: async () => ({ url: 'https://www.youtube.com/watch?v=abc123', title: 'Track' }),
    fetchImpl: async () => new Response(Buffer.from('audio bytes'), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg', 'content-length': '11' },
    }),
  });
  await service.download('play', 'track', { onProgress: value => progress.push(value) });
  assert.ok(progress.some(item => item.stage === 'Buscando resultado'));
  assert.ok(progress.some(item => item.stage === 'Descargando archivo'));
  assert.ok(progress.at(-1).progress >= 90);
});

test('YouTube reintenta con la consulta compatible si Wakafy rechaza el formato inicial', async () => {
  const requests = [];
  const service = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: publicLookup,
    youtubeSearch: async () => ({ url: 'https://www.youtube.com/watch?v=abc123', title: 'Track' }),
    fetchImpl: async url => {
      const requestUrl = new URL(url);
      requests.push(requestUrl);
      if (requests.length === 1) return new Response('invalid params', { status: 422 });
      return new Response(Buffer.from('audio bytes'), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      });
    },
  });
  const result = await service.download('play', 'track');
  assert.equal(result.length, 1);
  assert.equal(requests[0].searchParams.get('format'), 'mp3');
  assert.equal(requests[1].searchParams.get('format'), null);
});

test('YouTube prueba una URL canónica si los dos formatos reciben 422', async () => {
  const requests = [];
  const service = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: publicLookup,
    youtubeSearch: async () => ({ url: 'https://youtu.be/abc123?si=tracking', title: 'Track' }),
    fetchImpl: async url => {
      requests.push(new URL(url));
      if (requests.length < 3) return new Response('invalid params', { status: 422 });
      return new Response(Buffer.from('audio bytes'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    },
  });
  const result = await service.download('play', 'track');
  assert.equal(result.length, 1);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].searchParams.get('url'), 'https://www.youtube.com/watch?v=abc123');
  assert.equal(requests[2].searchParams.get('format'), 'mp3');
});

test('yt-dlp respeta YTDLP_PATH y selecciona el primer resultado de entries', async () => {
  let executable;
  const result = await runYtDlpSearch('artist song', {
    env: { YTDLP_PATH: '/opt/tools/yt-dlp' },
    execFileImpl(command, args, options, callback) {
      executable = command;
      assert.ok(args.includes('ytsearch1:artist song'));
      assert.equal(options.timeout, 30_000);
      callback(null, JSON.stringify({
        entries: [
          { id: 'first', title: 'First result' },
          { id: 'second', title: 'Second result' },
        ],
      }));
    },
  });
  assert.equal(executable, '/opt/tools/yt-dlp');
  assert.deepEqual(result, {
    url: 'https://www.youtube.com/watch?v=first',
    title: 'First result',
  });
});

test('plataformas sociales usan API Wakafy con metadatos directos y tamaño acotado', async () => {
  const requests = [];
  const service = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: publicLookup,
    fetchImpl: async (url) => {
      const requestUrl = new URL(url);
      requests.push(requestUrl);
      if (requestUrl.pathname === '/v1/media/igdl') {
        return jsonResponse({
          title: 'Instagram clip',
          items: [{ status: 'ok', kind: 'video', cdn_url: 'https://cdn.example.test/video' }],
        });
      }
      return new Response(Buffer.from('video bytes'), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    },
  });
  const files = await service.download('instagram', 'https://www.instagram.com/reel/abc/');
  assert.equal(files.length, 1);
  assert.equal(files[0].type, 'video');
  assert.equal(files[0].title, 'Instagram clip');
  assert.equal(requests[0].searchParams.get('direct'), '1');
  assert.equal(requests[0].searchParams.get('meta'), '1');
});

test('Spotify track and album embeds resolve metadata and download tracks sequentially', async () => {
  const queries = [];
  const service = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: publicLookup,
    youtubeSearch: async query => {
      queries.push(query);
      return { url: 'https://youtube.com/watch?v=abc123', title: query };
    },
    fetchImpl: async (url) => {
      const requestUrl = new URL(url);
      if (requestUrl.hostname === 'open.spotify.com') {
        const entity = requestUrl.pathname.includes('/album/')
          ? {
            name: 'Album', uri: 'spotify:album:albumid', subtitle: 'The artist',
            trackList: [{ title: 'Song A', subtitle: 'The artist' }, { title: 'Song B', subtitle: 'The artist' }],
          }
          : { name: 'Song', uri: 'spotify:track:trackid', title: 'Song', artists: [{ name: 'The artist' }] };
        const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ entity })}</script>`;
        return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response(Buffer.from('audio'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    },
  });
  const track = await service.download('spotify', 'https://open.spotify.com/track/trackid');
  assert.equal(track[0].title, 'Song - The artist');
  const album = await service.download('spotify', 'https://open.spotify.com/album/albumid');
  assert.equal(album.length, 2);
  assert.deepEqual(queries, ['Song The artist', 'Song A The artist', 'Song B The artist']);
  await assert.rejects(
    () => service.download('spotify', 'https://open.spotify.com/playlist/listid'),
    /no de listas de reproducción/,
  );
});

test('rechaza URL no HTTPS, hosts privados y respuestas que exceden el límite', async () => {
  assert.throws(() => parseHttpsUrl('http://youtube.com/watch?v=x'), /HTTPS/);
  let fetched = false;
  const privateService = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    fetchImpl: async () => { fetched = true; return new Response('no'); },
    youtubeSearch: async query => ({ url: `https://youtube.com/watch?v=${query}`, title: query }),
  });
  await assert.rejects(() => privateService.download('play', 'song'), /no es público/);
  assert.equal(fetched, false);

  const limited = createDownloadService({
    env: { WAKAFY_API_KEY: 'test-key', WAKAFY_BASE_URL: 'https://api.example.test' },
    lookup: publicLookup,
    maxFileBytes: 4,
    youtubeSearch: async () => ({ url: 'https://youtube.com/watch?v=x', title: 'x' }),
    fetchImpl: async () => new Response(Buffer.from('12345'), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg', 'content-length': '5' },
    }),
  });
  await assert.rejects(() => limited.download('ytmp3', 'song'), /excede el límite/);
});

test('la cola limita concurrencia y comparte descargas repetidas', async () => {
  const queue = new DownloadQueue({ concurrency: 1, maxWaiting: 2 });
  let release;
  let runs = 0;
  const task = () => {
    runs++;
    return new Promise(resolve => { release = resolve; });
  };
  const first = queue.run('same', task);
  const duplicate = queue.run('same', task);
  assert.equal(first, duplicate);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 1);
  release('done');
  assert.equal(await first, 'done');
  assert.equal(await duplicate, 'done');
});

test('los fallos de descarga se explican sin jerga', () => {
  const { DownloadError, downloadErrorText } = require('../services/downloadService');
  const cases = [
    [new DownloadError('El proveedor respondió HTTP 401.', 401), /no aceptó al bot/],
    [new DownloadError('El proveedor respondió HTTP 422.', 422), /Comprueba que sea público/],
    [new DownloadError('El proveedor respondió HTTP 503.', 503), /fallando ahora mismo/],
    [new DownloadError('El archivo excede el límite permitido.', 413), /pesa demasiado/],
    [new DownloadError('Falló la conexión de descarga: ENOTFOUND api.test'), /No hubo conexión/],
    [new DownloadError('El proveedor devolvió metadatos inválidos.'), /no entregó un archivo válido/],
    [new DownloadError('Ese TikTok es una galería de fotos. Solo puedo descargar videos.', 422), /galería de fotos/],
    [new TypeError('x is not a function'), /Algo falló/],
  ];
  for (const [error, expected] of cases) {
    assert.match(downloadErrorText(error), expected);
    assert.doesNotMatch(downloadErrorText(error), /HTTP|proveedor|metadatos|ENOTFOUND|function/);
  }
});
