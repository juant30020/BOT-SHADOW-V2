'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIntegrationStore } = require('../config/integration');
const { GroupDataStore } = require('../services/groupDataStore');
const { createAdminControlPlugin } = require('../plugins/adminControl');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-admin-control-'));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  const dataStore = new GroupDataStore(path.join(root, 'groups'));
  store.load();
  store.update(config => {
    config.groups.admin = 'admin@g.us';
    config.groups.primary = 'primary@g.us';
  });
  return {
    root, store, dataStore,
    clean() {
      dataStore.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function message(chat, sender, mention = null) {
  return {
    key: { remoteJid: chat, participant: sender },
    message: {
      extendedTextMessage: {
        text: 'admin command',
        contextInfo: { mentionedJid: mention ? [mention] : [] },
      },
    },
  };
}

function setup(env) {
  const participants = [
    { id: 'admin-one@s.whatsapp.net', admin: 'admin', notify: 'Admin uno' },
    { id: 'member@s.whatsapp.net', notify: 'Miembro' },
    { id: 'owner@s.whatsapp.net', notify: 'Owner' },
  ];
  const sent = [];
  const sock = {
    async groupMetadata() { return { participants }; },
    async sendMessage(jid, content) {
      const id = `admin-sent-${sent.length + 1}`;
      sent.push({ jid, content, id });
      return { key: { id } };
    },
    async groupParticipantsUpdate(...args) { sent.push({ action: args }); },
  };
  const plugin = createAdminControlPlugin({
    store: env.store,
    dataStore: env.dataStore,
    registry: { plugins: [{ id: 'ai', module: 'ai', command: '#ai', aliases: ['#ia'] }] },
    groupAdminCheck: async (_sock, group, sender) => group === 'admin@g.us' && sender === 'admin-one@s.whatsapp.net',
    botAdminCheck: async () => true,
    ownerCheck: (_key, sender) => sender === 'owner@s.whatsapp.net',
  });
  return { plugin, sock, sent };
}

test('el grupo admin limita controles a sus administradores y aplica moderación al principal', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock } = setup(env);
  const replies = [];
  const reply = async text => replies.push(text);

  await plugin.handler(message('admin@g.us', 'member@s.whatsapp.net'), sock, reply, true, '#admin estado');
  assert.match(replies.at(-1), /Solo para administradores/);

  await plugin.handler(
    message('admin@g.us', 'admin-one@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#admin silencio @member 30m spam',
  );
  const rules = await env.dataStore.activeModerationRules('primary@g.us', 'member@s.whatsapp.net', 'silence');
  assert.equal(rules.length, 1);
  assert.equal(rules[0].actor_owner, 0);

  await env.dataStore.addModerationRule('primary@g.us', {
    targetJid: 'member@s.whatsapp.net', type: 'ban', scope: 'ai', reason: 'owner rule',
    actorJid: 'owner@s.whatsapp.net', actorOwner: true, source: 'owner',
  });
  await plugin.handler(
    message('admin@g.us', 'admin-one@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#admin deban @member ai',
  );
  assert.match(replies.at(-1), /solo esa persona puede retirarlos/);
  assert.equal((await env.dataStore.activeModerationRules('primary@g.us', 'member@s.whatsapp.net', 'ban')).length, 1);
});

test('el owner puede enviar el menú delegado al grupo vinculado y las denuncias se consultan desde ahí', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock, sent } = setup(env);
  const replies = [];
  const reply = async text => replies.push(text);

  await plugin.handler(message('owner@s.whatsapp.net', 'owner@s.whatsapp.net'), sock, reply, false, '#comandos-admin', true);
  assert.equal(sent[0].jid, 'admin@g.us');
  assert.match(sent[0].content.text, /#admin estado/);

  const report = await env.dataStore.createReport('primary@g.us', 'member@s.whatsapp.net', 'reporter@s.whatsapp.net', 'spam');
  await env.dataStore.linkReportMessage('admin@g.us', 'admin@g.us', 'report-notification-1', report.ticket);
  await plugin.handler(
    message('admin@g.us', 'admin-one@s.whatsapp.net'),
    sock, reply, true, '#admin denuncias',
  );
  assert.match(replies.at(-1), new RegExp(report.ticket.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await plugin.handler({
    key: { remoteJid: 'admin@g.us', participant: 'admin-one@s.whatsapp.net' },
    message: {
      extendedTextMessage: {
        text: '#ticket',
        contextInfo: { stanzaId: 'report-notification-1', quotedMessage: { conversation: '🚨 Nueva denuncia' } },
      },
    },
  }, sock, reply, true, '#ticket');
  assert.equal(sent.at(-1).content.text, report.ticket);
  assert.equal(Object.keys(sent.at(-1).content).length, 1);
  await plugin.handler(
    message('admin@g.us', 'admin-one@s.whatsapp.net'),
    sock, reply, true, `#admin resolver ${report.ticket} kick`,
  );
  assert.ok(sent.some(item => item.action?.[2] === 'remove'));
  assert.equal((await env.dataStore.findReport(report.ticket)).status, 'resolved');
});

