'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const shadow = require('../plugins/shadow');

test('shadow scan sends each participant name, number, and ID without game stats', async () => {
  const sent = [];
  const replies = [];
  const message = { key: { remoteJid: 'group@g.us' } };
  const sock = {
    async groupMetadata() {
      return {
        participants: [
          { id: '15551234567@s.whatsapp.net', notify: 'Ana' },
          { id: '987654321@lid', phoneNumber: '15557654321', name: 'Luis\nVisible' },
        ],
      };
    },
    async sendMessage(jid, content) {
      sent.push({ jid, content });
    },
  };

  await shadow.handler(message, sock, async text => replies.push(text), true, '#shadow scan');

  assert.match(replies[0], /SHADOW \/\/ DEEP SYSTEM SCAN/);
  assert.match(replies[1], /RECOPILANDO INFORMACIÓN/);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map(item => item.jid), ['group@g.us', 'group@g.us']);
  assert.match(sent[0].content.text, /› Participante: Ana/);
  assert.match(sent[0].content.text, /› Número: 15551234567/);
  assert.match(sent[0].content.text, /› ID: 15551234567@s\.whatsapp\.net/);
  assert.match(sent[1].content.text, /› Participante: Luis Visible/);
  assert.match(sent[1].content.text, /› Número: 15557654321/);
  assert.match(sent[1].content.text, /› ID: 987654321@lid/);
  for (const { content } of sent) {
    assert.doesNotMatch(content.text, /Clase|Nivel|Energia|Habilidad|Estadisticas/);
  }
});
