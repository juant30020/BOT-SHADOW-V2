'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Image } = require('node-webpmux');
const { checkRateLimit, shouldNotifyLimit, rateLimitMessage } = require('../utils/rateLimit');

function loadWith(file, dependencies) {
  const filename = require.resolve(file);
  const localRequire = createRequire(filename);
  const mod = { exports: {} };
  const load = vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', '__dirname'], { filename });
  load(id => dependencies[id] ?? localRequire(id), mod, path.dirname(filename));
  return mod.exports;
}

test('la espera automática de #s+a conserva el aviso del límite de seis conversiones', t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const check = () => checkRateLimit('quota-test', { heavy: true, sticker: true });
  for (let i = 0; i < 6; i++) {
    assert.equal(check().limited, false);
    if (i < 5) now += 5000;
  }
  now += 2000;
  const wait = check();
  assert.equal(wait.reason, 'heavyCooldown');
  now += wait.remaining * 1000;
  const refusal = check();
  assert.equal(refusal.reason, 'heavy');
  assert.equal(shouldNotifyLimit(refusal), true);
  assert.match(rateLimitMessage(refusal), /6 conversiones por minuto/);
  assert.equal(shouldNotifyLimit(check()), false);
  now += 60000;
  assert.equal(check().limited, false);
});

test('un fallo al crear temporales avisa y libera el cupo de conversión en cada intento', async () => {
  let storageFull = true;
  const plugin = loadWith('../plugins/stickers', {
    '../utils/logger': { info() {}, error() {} },
    '../utils/linkMedia': {},
    '../utils/common': {
      ...require('../utils/common'),
      filepathTemp() {
        if (storageFull) throw Object.assign(new Error('disco lleno'), { code: 'ENOSPC' });
        return 'temporal-de-prueba';
      },
    },
    fs: { existsSync: () => false, promises: { unlink: async () => {} } },
    '../utils/baileys': {
      downloadContentFromMessage: async () => { throw Object.assign(new Error(), { userMsg: 'descarga iniciada' }); },
    },
    '../utils/soundSticker': {},
  });
  const replies = [];
  const sock = { sendMessage: async () => {} };
  const send = () => plugin.handler({ key: { remoteJid: 'chat' }, message: { videoMessage: { caption: '#s+a' } } },
    sock, text => replies.push(text));
  for (let i = 0; i < 30; i++) await send();
  assert.equal(replies.length, 30);
  assert.ok(replies.every(text => text.includes('espacio')));
  storageFull = false;
  await send();
  assert.equal(replies.at(-1), 'descarga iniciada');
});

test('el mensaje enviado contiene un sticker con sus dimensiones reales y su pista de audio', async () => {
  const { proto } = await import('@whiskeysockets/baileys');
  const { installSoundStickerSupport, sendSoundSticker } = loadWith('../utils/soundSticker', {
    fs: { readFileSync: () => '{}', promises: { writeFile: async () => {} } },
  });
  installSoundStickerSupport(proto);
  const img = await Image.getEmptyImage(true);
  img.convertToAnim();
  const frame = await Image.generateFrame({ img: await Image.getEmptyImage() });
  const sticker = await img.save(null, { width: 12, height: 8, frames: [frame, frame] });
  const messages = [];
  const sock = {
    user: { id: '100@s.whatsapp.net' },
    waUploadToServer: async (_, { mediaType }) => ({ mediaUrl: 'https://example.invalid/' + mediaType, directPath: '/' + mediaType }),
    async relayMessage(_, content) {
      assert.equal(Object.hasOwn(content, 'audioStickerMessage'), true);
      assert.equal(Object.hasOwn(content, 'stickerMessage'), false);
      messages.push(proto.Message.decode(proto.Message.encode(content).finish()));
    },
  };
  await sendSoundSticker(sock, '200@s.whatsapp.net', { sticker, audio: Buffer.from('pista de prueba'), seconds: 1 });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].audioMessage, null);
  const visual = messages[0].stickerMessage;
  assert.equal(visual.directPath, '/sticker');
  assert.equal(visual.width, 12);
  assert.equal(visual.height, 8);
  assert.equal(visual.isAnimated, true);
  assert.equal(visual.audioMessage.directPath, '/audio');
  assert.equal(visual.audioMessage.seconds, 1);
});

test('parseOverlayText y #s+a respetan cualquier prefijo global configurado', () => {
  const { parseOverlayText } = require('../plugins/stickers');
  assert.equal(parseOverlayText('#s "hola mundo"'), 'hola mundo');
  assert.equal(parseOverlayText('!s "hola mundo"'), 'hola mundo');
  assert.equal(parseOverlayText('!s+a texto libre'), 'texto libre');
  assert.equal(parseOverlayText('!s'), null);
});
