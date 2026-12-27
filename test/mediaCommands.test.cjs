'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Image } = require('node-webpmux');

function loadPlugin(relPath, deps) {
  const filename = require.resolve(relPath);
  const localRequire = createRequire(filename);
  const mod = { exports: {} };
  const fn = vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', '__dirname'], { filename });
  fn(id => deps[id] ?? localRequire(id), mod, path.dirname(filename));
  return mod.exports;
}

async function makeWebpBuffer(animated = false) {
  await Image.initLib();
  const img = await Image.getEmptyImage(animated);
  if (animated) {
    img.convertToAnim();
    const frame = await Image.generateFrame({ img: await Image.getEmptyImage() });
    return img.save(null, { width: 16, height: 16, frames: [frame, frame] });
  }
  await img.setImageData(Buffer.alloc(16 * 16 * 4, 255), { width: 16, height: 16 });
  return img.save(null);
}

test('#toimg valida stickers y convierte WebP en imagen JPEG', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-toimg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const webpBuf = await makeWebpBuffer(false);
  let currentBuf = Buffer.from('not-webp');

  const plugin = loadPlugin('../plugins/toimg', {
    '../utils/baileys': { downloadMediaMessage: async () => currentBuf },
    '../utils/common': {
      ...require('../utils/common'),
      sendReaction: async () => {},
      filepathTemp: (prefix, ext) => path.join(root, `${prefix}-${Math.random().toString(36).slice(2)}${ext}`),
    },
    '../utils/ffmpegQueue': {
      FfmpegBusyError: class extends Error {},
      execFfmpeg(_bin, args, _opts, cb) {
        for (const a of args) {
          if (String(a).endsWith('.jpg')) fs.writeFileSync(a, Buffer.from([0xff, 0xd8, 0xff]));
        }
        cb(null, '', '');
      },
    },
    '../utils/logger': { info() {}, warn() {}, error() {} },
  });

  const replies = [];
  const sent = [];
  const sock = { sendMessage: async (_jid, content) => sent.push(content) };
  await plugin.handler({ key: { remoteJid: 'chat@s.whatsapp.net' }, message: { conversation: '#toimg' } }, sock, t => replies.push(t));
  assert.match(replies.at(-1), /Responde al sticker/);

  const quotedMsg = {
    key: { remoteJid: 'chat@s.whatsapp.net' },
    message: { extendedTextMessage: { text: '#toimg', contextInfo: { stanzaId: 's1', quotedMessage: { stickerMessage: { url: 'x' } } } } },
  };
  await plugin.handler(quotedMsg, sock, t => replies.push(t));
  assert.match(replies.at(-1), /Sticker no compatible/);

  currentBuf = webpBuf;
  await plugin.handler(quotedMsg, sock, t => replies.push(t));
  assert.ok(sent.some(m => Buffer.isBuffer(m.image) && m.mimetype === 'image/jpeg'));
});

test('#tomp4 valida sticker animado y canaliza frames hacia FFmpeg', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-tomp4-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const animBuf = await makeWebpBuffer(true);
  let currentBuf = Buffer.from('bad');

  const plugin = loadPlugin('../plugins/tomp4', {
    '../utils/baileys': {
      downloadMediaMessage: async () => currentBuf,
      downloadContentFromMessage: async () => [],
    },
    '../utils/common': {
      ...require('../utils/common'),
      sendReaction: async () => {},
      filepathTemp: (prefix, ext) => path.join(root, `${prefix}-${Math.random().toString(36).slice(2)}${ext}`),
    },
    '../utils/ffmpegQueue': {
      FfmpegBusyError: class extends Error {},
      execFfmpeg(_bin, args, opts, cb) {
        const { PassThrough } = require('stream');
        const stdin = new PassThrough();
        stdin.resume();
        opts.onSpawn?.({ stdin, kill() {} });
        fs.writeFileSync(args.at(-1), Buffer.from('mp4-bytes'));
        setTimeout(() => cb(null, '', ''), 20);
      },
    },
    '../utils/logger': { info() {}, warn() {}, error() {} },
    '../utils/soundSticker': { findSoundStickerAudio: () => null },
  });

  const replies = [];
  const sent = [];
  const sock = { sendMessage: async (_jid, content) => sent.push(content) };
  await plugin.handler({ key: { remoteJid: 'chat@s.whatsapp.net' }, message: { conversation: '#tomp4' } }, sock, t => replies.push(t));
  assert.match(replies.at(-1), /Responde a un sticker/);

  const quotedMsg = {
    key: { remoteJid: 'chat@s.whatsapp.net' },
    message: { extendedTextMessage: { text: '#tomp4', contextInfo: { stanzaId: 's2', quotedMessage: { stickerMessage: { url: 'x' } } } } },
  };
  await plugin.handler(quotedMsg, sock, t => replies.push(t));
  assert.match(replies.at(-1), /Sticker no compatible/);

  currentBuf = animBuf;
  await plugin.handler(quotedMsg, sock, t => replies.push(t));
  assert.ok(sent.some(m => Buffer.isBuffer(m.video) && m.gifPlayback === true));
});

test('#s-name actualiza metadatos EXIF en WebP y soporta prefijo personalizado', async () => {
  const webpBuf = await makeWebpBuffer(false);
  const plugin = loadPlugin('../plugins/namesticker', {
    '../utils/baileys': {
      downloadContentFromMessage: async () => [webpBuf],
    },
    '../utils/logger': { info() {}, warn() {}, error() {} },
    '../utils/soundSticker': { sendSoundSticker: async () => {}, findSoundStickerAudio: () => null },
  });

  const sent = [];
  const replies = [];
  const sock = { sendMessage: async (_jid, content) => sent.push(content) };

  await plugin.handler({ key: { remoteJid: 'chat@s.whatsapp.net' }, message: { conversation: '#s-name' } }, sock, t => replies.push(t));
  assert.match(replies.at(-1), /Responde a un sticker/);

  const quoted = text => ({
    key: { remoteJid: 'chat@s.whatsapp.net' },
    message: {
      extendedTextMessage: {
        text,
        contextInfo: { stanzaId: 'q1', quotedMessage: { stickerMessage: { width: 512, height: 512 } } },
      },
    },
  });

  await plugin.handler(quoted('!s-name "MiPack" "Juan"'), sock, t => replies.push(t));
  assert.equal(sent.length, 1);
  const outImg = new Image();
  await outImg.load(sent[0].sticker);
  const exifText = outImg.exif.toString('utf8');
  assert.match(exifText, /MiPack/);
  assert.match(exifText, /Juan/);
});

test('#recortar valida límites, modos y genera video cuadrado 1:1', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-recortar-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const execCalls = [];

  const plugin = loadPlugin('../plugins/recortar', {
    child_process: {
      execFile(_bin, _args, _opts, cb) {
        cb(null, '', 'Duration: 00:00:05.00\nStream #0:0: Video: h264, 1280x720\nStream #0:1: Audio: aac');
      },
    },
    '../utils/ffmpegQueue': {
      execFfmpeg(_bin, args, _opts, cb) {
        execCalls.push(args);
        fs.writeFileSync(args.at(-1), Buffer.from('square-mp4'));
        cb(null, '', '');
      },
    },
    '../utils/baileys': { downloadContentFromMessage: async () => [Buffer.from('video-in')] },
    '../utils/common': {
      ...require('../utils/common'),
      sendReaction: async () => {},
      filepathTemp: (prefix, ext) => path.join(root, `${prefix}-${Math.random().toString(36).slice(2)}${ext}`),
    },
    '../utils/logger': { info() {}, warn() {}, error() {} },
  });

  const replies = [];
  const sent = [];
  const sock = { sendMessage: async (_jid, content) => sent.push(content) };

  await plugin.handler({ key: { remoteJid: 'chat@s.whatsapp.net' }, message: { conversation: '#recortar' } }, sock, t => replies.push(t));
  assert.match(replies.at(-1), /Hacer cuadrado un video/);

  await plugin.handler({
    key: { remoteJid: 'chat@s.whatsapp.net' },
    message: { videoMessage: { caption: '#recortar blur', seconds: 999, fileLength: 1024 } },
  }, sock, t => replies.push(t));
  assert.match(replies.at(-1), /Video demasiado largo/);

  await plugin.handler({
    key: { remoteJid: 'chat@s.whatsapp.net' },
    message: { videoMessage: { caption: '#recortar blur', seconds: 5, fileLength: 1024 } },
  }, sock, t => replies.push(t));
  assert.equal(sent.length, 1);
  assert.match(sent[0].caption, /Video con fondo difuminado/);
  assert.match(execCalls[0].join(' '), /boxblur=10:2/);
});
