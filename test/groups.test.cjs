'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIntegrationStore } = require('../config/integration');
const { createGroupPlugin } = require('../plugins/groups');
const { installGroupCache } = require('../utils/groupCache');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-groups-'));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  store.update(config => {
    config.modules.groups = true;
    config.policies['group@g.us'] = { modules: ['groups'] };
  });
  return { root, store, clean: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('antilink queda apagado por defecto y elimina enlaces solo con admin del bot', async t => {
  const env = fixture();
  t.after(env.clean);
  let deleted = 0;
  const plugin = createGroupPlugin({
    store: env.store,
    groupAdminCheck: async (_sock, _chat, sender) => sender === 'admin@s.whatsapp.net',
    botAdminCheck: async () => true,
    notify() {},
  });
  const sock = {
    async sendMessage(_chat, content) { if (content.delete) deleted++; },
  };
  const message = {
    key: { remoteJid: 'group@g.us', participant: 'member@s.whatsapp.net', id: 'm1' },
    message: { conversation: 'https://example.test' },
  };
  assert.equal(await plugin.observeMessage(message, sock), false);
  env.store.update(config => { config.groupFeatures['group@g.us'] = { antilink: true }; });
  assert.equal(await plugin.observeMessage(message, sock), true);
  assert.equal(deleted, 1);
});

test('welcome/goodbye son opt-in y se protegen de eventos duplicados', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({ store: env.store, now: () => 10_000 });
  env.store.update(config => { config.groupFeatures['group@g.us'] = { welcome: true }; });
  const sent = [];
  const sock = { async sendMessage(chat, content) { sent.push({ chat, content }); } };
  const event = { id: 'group@g.us', action: 'add', participants: ['new@s.whatsapp.net'] };
  await plugin.handleParticipantUpdate(sock, event);
  await plugin.handleParticipantUpdate(sock, event);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].content.mentions, ['new@s.whatsapp.net']);
  assert.match(sent[0].content.text, /Bienvenido/);
});

test('bienvenida y despedida admiten textos personalizados y no saludan al bot', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({ store: env.store, now: () => 20_000 });
  env.store.update(config => {
    config.groupFeatures['group@g.us'] = {
      welcome: true,
      goodbye: true,
      welcomeMessage: 'Bienvenido {participant} a {group}.',
      goodbyeMessage: 'Hasta pronto {participant}.',
    };
  });
  const sent = [];
  const sock = {
    user: { id: 'bot@s.whatsapp.net' },
    async groupMetadata() { return { subject: 'Comunidad' }; },
    async sendMessage(chat, content) { sent.push({ chat, content }); },
  };
  await plugin.handleParticipantUpdate(sock, { id: 'group@g.us', action: 'add', participants: ['bot@s.whatsapp.net'] });
  assert.equal(sent.length, 0);
  await plugin.handleParticipantUpdate(sock, { id: 'group@g.us', action: 'add', participants: ['new@s.whatsapp.net'] });
  await plugin.handleParticipantUpdate(sock, { id: 'group@g.us', action: 'remove', participants: ['old@s.whatsapp.net'] });
  assert.match(sent[0].content.text, /Bienvenido @new a Comunidad/);
  assert.match(sent[1].content.text, /Hasta pronto @old/);
});

test('antidelete es opt-in, restaura texto/captions una vez y no conserva medios', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({ store: env.store, now: () => 10_000 });
  const sent = [];
  const sock = { async sendMessage(chat, content) { sent.push({ chat, content }); } };
  const message = {
    key: { remoteJid: 'group@g.us', participant: 'member@s.whatsapp.net', id: 'm2' },
    message: { extendedTextMessage: { text: 'texto original' } },
  };
  await plugin.observeMessage(message, sock);
  await plugin.handleMessageUpdate(sock, [{
    key: message.key,
    update: { messageStubType: 1 },
  }], 1);
  assert.equal(sent.length, 0);

  env.store.update(config => { config.groupFeatures['group@g.us'] = { antidelete: true }; });
  await plugin.observeMessage(message, sock);
  await plugin.handleMessageUpdate(sock, [{
    key: message.key,
    update: { messageStubType: 1 },
  }], 1);
  await plugin.handleMessageDelete(sock, { keys: [message.key] });
  assert.equal(sent.length, 1);
  assert.match(sent[0].content.text, /texto original/);
  assert.deepEqual(sent[0].content.mentions, ['member@s.whatsapp.net']);

  await plugin.observeMessage({
    ...message,
    key: { ...message.key, id: 'media-only' },
    message: { imageMessage: { mimetype: 'image/jpeg' } },
  }, sock);
  await plugin.handleMessageDelete(sock, { keys: [{ ...message.key, id: 'media-only' }] });
  assert.equal(sent.length, 1);
});

test('acciones de grupo verifican permisos del administrador de WhatsApp y del bot', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({
    store: env.store,
    groupAdminCheck: async (_sock, _chat, sender) => sender === 'admin@s.whatsapp.net',
    botAdminCheck: async () => false,
  });
  env.store.update(config => { config.groupFeatures['group@g.us'] = { kick: true }; });
  const replies = [];
  await plugin.handler({
    key: { remoteJid: 'group@g.us', participant: 'admin@s.whatsapp.net' },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: ['member@s.whatsapp.net'] } } },
  }, {}, async text => replies.push(text), true, '#kick @member', false);
  assert.match(replies.at(-1), /bot necesita ser administrador/);
});

test('el listener de participantes del socket se registra una sola vez', () => {
  const callbacks = [];
  const sock = {
    groupMetadata: async () => ({ participants: [] }),
    ev: { on(event) { callbacks.push(event); } },
  };
  installGroupCache(sock, () => {});
  installGroupCache(sock, () => {});
  assert.equal(callbacks.filter(event => event === 'group-participants.update').length, 1);
});
