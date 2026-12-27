'use strict';

const path = require('node:path');
const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { SHIP_PAIR_FILE } = require('../config/paths');
fs.mkdirSync(path.dirname(SHIP_PAIR_FILE), { recursive: true });
fs.writeFileSync(SHIP_PAIR_FILE, JSON.stringify([
  { phone: '573000000101', lid: '100000000000101@lid' },
  { phone: '573000000102', lid: '100000000000102@lid' },
]));
const plugin = require('../plugins/social');

function message(body, sender, mentionedJid = []) {
  return {
    key: { remoteJid: 'social@g.us', participant: sender },
    message: { extendedTextMessage: { text: body, contextInfo: { mentionedJid } } },
  };
}

const sent = [];
const sock = {
  async sendMessage(_chatId, content) { sent.push(content); return content; },
  async groupMetadata() {
    return { participants: [
      { id: 'a@s.whatsapp.net', notify: 'Ana' },
      { id: 'b@s.whatsapp.net', notify: 'Beto' },
      { id: 'c@s.whatsapp.net', notify: 'Caro' },
    ] };
  },
};

test('ship usa dos menciones y formarpareja requiere aceptacion', async () => {
  const replies = [];
  const reply = text => { replies.push(String(text)); };
  await plugin.handler(message('#ship @a @b', 'c@s.whatsapp.net', ['a@s.whatsapp.net', 'b@s.whatsapp.net']), sock, reply, true, '#ship @a @b');
  const ship = sent.pop();
  assert.match(ship.text, /@a.*@b/s);
  assert.deepEqual(ship.mentions, ['a@s.whatsapp.net', 'b@s.whatsapp.net']);

  await plugin.handler(message('#formarpareja @b', 'a@s.whatsapp.net', ['b@s.whatsapp.net']), sock, reply, true, '#formarpareja @b');
  assert.match(sent.pop().text, /aceptar|rechazar/i);
  await plugin.handler(message('#formarpareja aceptar', 'b@s.whatsapp.net'), sock, reply, true, '#formarpareja aceptar');
  assert.match(sent.pop().text, /Pareja formada/i);
});

test('formarpareja no acepta solicitudes inexistentes', async () => {
  const replies = [];
  await plugin.handler(message('#formarpareja aceptar', 'c@s.whatsapp.net'), sock, text => replies.push(String(text)), true, '#formarpareja aceptar');
  assert.match(replies[0], /no tienes.*solicitud/i);
});

test('owner puede forzar parejas, kiss y divorcios, y los comandos forzados rechazan usuarios', async () => {
  const sent = [];
  const replies = [];
  const sock = {
    async groupMetadata() {
      return { participants: [
        { id: 'a@s.whatsapp.net', notify: 'Ana' },
        { id: 'b@s.whatsapp.net', notify: 'Beto' },
        { id: 'c@s.whatsapp.net', notify: 'Caro' },
      ] };
    },
    async sendMessage(_chat, content) { sent.push(content); },
  };
  await plugin.handler(message('#forzarpareja @a @b', 'owner@s.whatsapp.net', ['a@s.whatsapp.net', 'b@s.whatsapp.net']), sock, text => replies.push(String(text)), true, '#forzarpareja @a @b', true);
  assert.match(sent.pop().text, /@a.*@b/s);
  await plugin.handler(message('#kiss @b', 'a@s.whatsapp.net', ['b@s.whatsapp.net']), sock, text => replies.push(String(text)), true, '#kiss @b', false);
  const kiss = sent.pop();
  assert.match(kiss.text, /@a.*@b/s);
  assert.deepEqual(kiss.mentions, ['a@s.whatsapp.net', 'b@s.whatsapp.net']);
  await plugin.handler(message('#divorcio @a @b', 'a@s.whatsapp.net', ['a@s.whatsapp.net', 'b@s.whatsapp.net']), sock, text => replies.push(String(text)), true, '#divorcio @a @b', false);
  assert.match(sent.pop().text, /Divorcio/);
  await plugin.handler(message('#forzarpareja @a @b', 'c@s.whatsapp.net', ['a@s.whatsapp.net', 'b@s.whatsapp.net']), sock, text => replies.push(String(text)), true, '#forzarpareja @a @b', false);
  assert.match(replies.pop(), /Solo para el propietario/);
});

test('kiss rechaza personas que no forman pareja', async () => {
  const replies = [];
  const sock = { async groupMetadata() { return { participants: [] }; }, async sendMessage() {} };
  await plugin.handler(message('#kiss @y', 'x@s.whatsapp.net', ['y@s.whatsapp.net']), sock, text => replies.push(String(text)), true, '#kiss @y', false);
  assert.match(replies[0], /solo funciona entre personas que ya forman una pareja/i);
});

test('resuelve el nombre de un participante LID y usa su número si falta el nombre', async () => {
  const sock = {
    async groupMetadata() {
      return { participants: [
        { id: '12345@lid', phoneNumber: '573001112233', notify: 'Diana' },
        { id: '573004445566@s.whatsapp.net', notify: '' },
      ] };
    },
    async sendMessage(_chat, content) { this.last = content; },
  };
  await plugin.handler(message('#ship @a @b', 'c@s.whatsapp.net', ['12345@lid', '573004445566@s.whatsapp.net']), sock, () => {}, true, '#ship @a @b');
  assert.match(sock.last.text, /@12345.*@573004445566/s);
  assert.deepEqual(sock.last.mentions, ['12345@lid', '573004445566@s.whatsapp.net']);
  assert.doesNotMatch(sock.last.text, /persona [12]|usuario/);
});

test('compatibilidad analiza mensajes recientes de ambas personas y cita hasta dos por persona', () => {
  const result = plugin.analyzeConversation([
    { sender: 'a@s.whatsapp.net', text: 'jaja ese video estuvo genial 😂' },
    { sender: 'a@s.whatsapp.net', text: 'me dio mucha risa' },
    { sender: 'b@s.whatsapp.net', text: 'jajaja totalmente genial 😂' },
    { sender: 'b@s.whatsapp.net', text: 'me dio risa también' },
  ], ['a@s.whatsapp.net', 'b@s.whatsapp.net']);
  assert.ok(result.value >= 1 && result.value <= 99);
  assert.equal(result.total, 4);
  assert.equal(result.quotes[0].length, 2);
  assert.equal(result.quotes[1].length, 2);
  assert.match(result.reason, /humor|tema|tono/i);
});

test('ship no muestra frases citadas del historial', async () => {
  const sent = [];
  const sock = { async sendMessage(_chat, content) { sent.push(content); } };
  await plugin.handler(message('#ship @a @b', 'c@s.whatsapp.net', ['a@s.whatsapp.net', 'b@s.whatsapp.net']), sock, () => {}, true, '#ship @a @b');
  assert.doesNotMatch(sent.pop().text, /Citas analizadas|jaja|“|”/i);
});

test('ship aplica la compatibilidad privada del owner y Bea sin cambiar el formato', async () => {
  const sent = [];
  const sock = { async sendMessage(_chat, content) { sent.push(content); } };
  const owner = '573000000101@s.whatsapp.net';
  const bea = '573000000102@s.whatsapp.net';
  await plugin.handler(message('#ship @owner @bea', '573099999999@s.whatsapp.net', [owner, bea]), sock, () => {}, true, '#ship @owner @bea');
  const preferred = sent.pop();
  const preferredScore = Number(preferred.text.match(/\*(\d+)%\*/)?.[1]);
  assert.ok(preferredScore >= 95 && preferredScore <= 100);

  await plugin.handler(message('#ship @owner @other', '573099999999@s.whatsapp.net', [owner, '573000000000@s.whatsapp.net']), sock, () => {}, true, '#ship @owner @other');
  const low = sent.pop();
  const lowScore = Number(low.text.match(/\*(\d+)%\*/)?.[1]);
  assert.ok(lowScore >= 0 && lowScore <= 5);
  assert.doesNotMatch(preferred.text, /especial|owner|Bea/i);
  assert.doesNotMatch(low.text, /especial|owner|Bea/i);
});

test('ship reconoce Ana y Bea aunque Baileys entregue LID', async () => {
  const sent = [];
  const sock = {
    async groupMetadata() {
      return { participants: [
        { id: 'ana-lid@lid', phoneNumber: '+57 300 0000101', notify: 'Otro nombre' },
        { id: 'bea-lid@lid', phoneNumber: '+57 300 0000102', notify: 'Bea' },
      ] };
    },
    async sendMessage(_chat, content) { sent.push(content); },
  };
  await plugin.handler(message('#ship @ana @bea', '573099999999@s.whatsapp.net', ['ana-lid@lid', 'bea-lid@lid']), sock, () => {}, true, '#ship @ana @bea');
  const result = sent.pop();
  assert.equal(Number(result.text.match(/\*(\d+)%\*/)?.[1]), 100);
});

test('ship reconoce los LID configurados de Ana y Bea sin metadata de participantes', async () => {
  const sent = [];
  const sock = { async sendMessage(_chat, content) { sent.push(content); } };
  await plugin.handler(
    message('#ship @ana @bea', '573099999999@s.whatsapp.net', [
      '100000000000101@lid',
      '100000000000102@lid',
    ]),
    sock,
    () => {},
    true,
    '#ship @ana @bea',
  );
  const result = sent.pop();
  assert.equal(Number(result.text.match(/\*(\d+)%\*/)?.[1]), 100);
});

test('ship limita a Bea con cualquier otra persona a un máximo de 5%', async () => {
  const sent = [];
  const sock = { async sendMessage(_chat, content) { sent.push(content); } };
  const other = '573099999999@s.whatsapp.net';

  await plugin.handler(
    message('#ship @bea @otra', '573088888888@s.whatsapp.net', [
      '100000000000102@lid',
      other,
    ]),
    sock,
    () => {},
    true,
    '#ship @bea @otra',
  );
  const beaFirst = Number(sent.pop().text.match(/\*(\d+)%\*/)?.[1]);

  await plugin.handler(
    message('#ship @otra @bea', '573088888888@s.whatsapp.net', [
      other,
      '100000000000102@lid',
    ]),
    sock,
    () => {},
    true,
    '#ship @otra @bea',
  );
  const beaSecond = Number(sent.pop().text.match(/\*(\d+)%\*/)?.[1]);

  assert.ok(beaFirst >= 0 && beaFirst <= 5);
  assert.ok(beaSecond >= 0 && beaSecond <= 5);
});
