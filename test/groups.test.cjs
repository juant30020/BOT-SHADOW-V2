'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIntegrationStore } = require('../config/integration');
const { createGroupPlugin } = require('../plugins/groups');
const { installGroupCache, cachedGroupList } = require('../utils/groupCache');
const { GroupDataStore } = require('../services/groupDataStore');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'botshadow-groups-'));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  const dataStore = new GroupDataStore(path.join(root, 'groups'));
  store.load();
  store.update(config => {
    config.modules.groups = true;
    config.policies['group@g.us'] = { modules: ['groups'] };
  });
  return {
    root,
    store,
    dataStore,
    clean() {
      dataStore.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function moderationFixture(env) {
  const participants = [
    { id: 'admin-1@s.whatsapp.net', notify: 'Admin uno', admin: 'admin' },
    { id: 'admin-2@s.whatsapp.net', notify: 'Admin dos', admin: 'admin' },
    { id: 'owner@s.whatsapp.net', notify: 'Owner', admin: 'admin' },
    { id: 'member@s.whatsapp.net', notify: 'Miembro' },
    { id: 'reporter-1@s.whatsapp.net', notify: 'Reportero uno' },
    { id: 'reporter-2@s.whatsapp.net', notify: 'Reportero dos' },
    { id: 'reporter-3@s.whatsapp.net', notify: 'Reportero tres' },
  ];
  env.store.update(config => { config.identity.ownerNumber = '573999999999'; });
  const sent = [];
  const sock = {
    user: { id: 'bot@s.whatsapp.net' },
    async groupMetadata() { return { subject: 'Grupo de prueba', participants }; },
    async sendMessage(chat, content) {
      const id = `group-sent-${sent.length + 1}`;
      sent.push({ chat, content, id });
      return { key: { id } };
    },
    async groupParticipantsUpdate(...args) { sent.push({ groupAction: args }); },
  };
  const adminJids = new Set(['admin-1@s.whatsapp.net', 'admin-2@s.whatsapp.net']);
  const plugin = createGroupPlugin({
    store: env.store,
    dataStore: env.dataStore,
    registry: { plugins: [
      { id: 'ai', module: 'ai', command: '#ai', aliases: ['#ia'] },
      { id: 'downloads', module: 'downloads', command: '#play', aliases: ['#p'] },
      { id: 'group-tools', module: 'groups', command: '#silence', aliases: ['#kick'] },
    ] },
    ownerCheck: (_key, sender) => sender === 'owner@s.whatsapp.net',
    groupAdminCheck: async (_sock, _chat, sender) => adminJids.has(sender),
    botAdminCheck: async () => true,
    notify() {},
  });
  return { plugin, sock, sent, participants };
}

function moderationMessage(sender, target, id = 'moderation-message') {
  return {
    key: { remoteJid: 'group@g.us', participant: sender, id },
    message: { extendedTextMessage: { text: 'moderation command', contextInfo: { mentionedJid: target ? [target] : [] } } },
  };
}

test('antilink queda apagado por defecto y elimina enlaces solo con admin del bot', async t => {
  const env = fixture();
  t.after(env.clean);
  let deleted = 0;
  const plugin = createGroupPlugin({
    store: env.store,
    dataStore: env.dataStore,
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
  const plugin = createGroupPlugin({ store: env.store, dataStore: env.dataStore, now: () => 10_000 });
  env.store.update(config => { config.groupFeatures['group@g.us'] = { welcome: true }; });
  const sent = [];
  const sock = { async sendMessage(chat, content) { sent.push({ chat, content }); } };
  const event = { id: 'group@g.us', action: 'add', participants: ['new@s.whatsapp.net'] };
  await plugin.handleParticipantUpdate(sock, event);
  await plugin.handleParticipantUpdate(sock, event);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].content.mentions, ['new@s.whatsapp.net']);
  assert.match(sent[0].content.text, /bienvenida/);
});

test('welcome y goodbye desde la UI no dependen del interruptor global de herramientas', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({ store: env.store, dataStore: env.dataStore });
  env.store.update(config => {
    config.modules.groups = false;
    config.groupFeatures['group@g.us'] = { welcome: true };
  });
  const sent = [];
  const sock = { async sendMessage(chat, content) { sent.push({ chat, content }); } };
  await plugin.handleParticipantUpdate(sock, { id: 'group@g.us', action: 'add', participants: [{ id: 'new-ui@s.whatsapp.net' }] });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].content.mentions, ['new-ui@s.whatsapp.net']);
});

test('bienvenida y despedida admiten textos personalizados y no saludan al bot', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({ store: env.store, dataStore: env.dataStore, now: () => 20_000 });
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
  await plugin.handleParticipantUpdate(sock, { id: 'group@g.us', action: 'add', participants: ['new-custom@s.whatsapp.net'] });
  await plugin.handleParticipantUpdate(sock, { id: 'group@g.us', action: 'remove', participants: ['old@s.whatsapp.net'] });
  assert.match(sent[0].content.text, /Bienvenido @new-custom a Comunidad/);
  assert.match(sent[1].content.text, /Hasta pronto @old/);
});

test('antidelete es opt-in, restaura texto/captions una vez y no conserva medios', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({ store: env.store, dataStore: env.dataStore, now: () => 10_000 });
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
    dataStore: env.dataStore,
    groupAdminCheck: async (_sock, _chat, sender) => sender === 'admin@s.whatsapp.net',
    botAdminCheck: async () => false,
  });
  env.store.update(config => { config.groupFeatures['group@g.us'] = { kick: true }; });
  const replies = [];
  await plugin.handler({
    key: { remoteJid: 'group@g.us', participant: 'admin@s.whatsapp.net' },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: ['member@s.whatsapp.net'] } } },
  }, {}, async text => replies.push(text), true, '#kick @member', false);
  assert.match(replies.at(-1), /SHADOW no administra este grupo/);
});

test('#silence borra mensajes y el comando de la persona sin contestarle', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock, sent } = moderationFixture(env);
  const replies = [];
  await plugin.handler(
    moderationMessage('admin-1@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, async text => replies.push(text), true, '#silence @member 10m flood', false,
  );
  assert.match(replies[0], /Persona silenciada[\s\S]*10 minutos/);
  const command = moderationMessage('member@s.whatsapp.net', null, 'blocked-command');
  command.message = { conversation: '#play canción' };
  assert.equal(await plugin.observeMessage(command, sock), true);
  assert.ok(sent.some(item => item.content.delete?.id === 'blocked-command'));
  assert.equal(sent.filter(item => item.chat === 'group@g.us' && item.content.text).length, 0);
});

test('solo el owner puede retirar un silencio que él impuso', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock } = moderationFixture(env);
  const replies = [];
  const reply = async text => replies.push(text);
  await plugin.handler(
    moderationMessage('owner@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#silence @member permanente owner-rule', true,
  );
  await plugin.handler(
    moderationMessage('admin-2@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#dessilence @member', false,
  );
  assert.match(replies.at(-1), /solo esa persona puede retirarlo/);
  assert.equal((await env.dataStore.activeModerationRules('group@g.us', 'member@s.whatsapp.net', 'silence')).length, 1);
  await plugin.handler(
    moderationMessage('owner@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#dessilence @member', true,
  );
  assert.equal((await env.dataStore.activeModerationRules('group@g.us', 'member@s.whatsapp.net', 'silence')).length, 0);
});

test('#ban bloquea módulos y otro administrador revoca solo reglas no creadas por el owner', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock } = moderationFixture(env);
  const replies = [];
  const reply = async text => replies.push(text);
  await plugin.handler(
    moderationMessage('admin-1@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#ban @member ai,downloads', false,
  );
  assert.deepEqual(
    (await env.dataStore.activeModerationRules('group@g.us', 'member@s.whatsapp.net', 'ban')).map(rule => rule.scope).sort(),
    ['ai', 'downloads'],
  );
  await plugin.handler(
    moderationMessage('admin-2@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#deban @member ai', false,
  );
  await plugin.handler(
    moderationMessage('owner@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#ban @member downloads', true,
  );
  await plugin.handler(
    moderationMessage('admin-2@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#deban @member downloads', false,
  );
  assert.match(replies.at(-1), /solo esa persona puede retirarlos/);
  await plugin.handler(
    moderationMessage('owner@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, reply, true, '#deban @member downloads', true,
  );
  assert.equal((await env.dataStore.activeModerationRules('group@g.us', 'member@s.whatsapp.net', 'ban')).length, 0);
});

test('#denuncia avisa al owner, silencia al tercer denunciante y permite resolver el ticket', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock, sent } = moderationFixture(env);
  env.store.update(config => { config.groups.admin = 'admin@g.us'; });
  const replies = [];
  const reporters = [
    'reporter-1@s.whatsapp.net',
    'reporter-2@s.whatsapp.net',
    'reporter-3@s.whatsapp.net',
  ];
  for (const [index, reporter] of reporters.entries()) {
    await plugin.handler(
      moderationMessage(reporter, 'member@s.whatsapp.net', `report-${index}`),
      sock, async text => replies.push(text), true, `#denuncia @member motivo ${index}`, false,
    );
  }
  const ownerReports = sent.filter(item => item.chat === '573999999999@s.whatsapp.net');
  const adminReports = sent.filter(item => item.chat === 'admin@g.us');
  assert.equal(ownerReports.length, 3);
  assert.equal(adminReports.length, 3);
  assert.match(adminReports[0].content.text, /NUEVA DENUNCIA/);
  assert.match(adminReports[0].content.text, /Persona denunciada:\* Miembro/);
  assert.doesNotMatch(adminReports[0].content.text, /Ticket:|@lid/);
  assert.match(adminReports[0].content.text, /Responde a este aviso con `#ticket`/);
  assert.match(ownerReports[0].content.text, /Responde a este aviso con `#ticket`/);
  const ticket = (await env.dataStore.listReports('group@g.us'))[0].ticket;
  assert.match(replies.at(-1), /silencio automático/);
  assert.equal((await env.dataStore.activeModerationRules('group@g.us', 'member@s.whatsapp.net', 'silence'))
    .some(rule => rule.source === 'report-threshold'), true);

  await plugin.handler(
    { key: { remoteJid: '573999999999@s.whatsapp.net', participant: 'owner@s.whatsapp.net' }, message: { conversation: '' } },
    sock, async text => replies.push(text), false, `#denuncia resolver ${ticket} advertir`, true,
  );
  const state = await env.dataStore.open('group@g.us');
  assert.equal(env.dataStore.one(state, 'SELECT COUNT(*) AS count FROM warnings').count, 1);
  assert.ok(sent.some(item =>
    item.chat === 'group@g.us'
      && /⚠️ Advertencia/.test(item.content.text || '')
    && /Denuncia: motivo \d/.test(item.content.text || ''),
  ));
  await plugin.handler(
    { key: { remoteJid: '573999999999@s.whatsapp.net', participant: 'owner@s.whatsapp.net' }, message: { conversation: '' } },
    sock, async text => replies.push(text), false, `#denuncia resolver ${ticket} advertir`, true,
  );
  assert.match(replies.at(-1), /ya resuelta/);
  assert.equal(env.dataStore.one(state, 'SELECT COUNT(*) AS count FROM warnings').count, 1, 'una denuncia cerrada no vuelve a aplicarse');
  await plugin.handler(
    moderationMessage('admin-2@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, async text => replies.push(text), true, '#dessilence @member', false,
  );
  assert.equal((await env.dataStore.activeModerationRules('group@g.us', 'member@s.whatsapp.net', 'silence')).length, 0);
});

test('#denuncia resolver kick no cierra la denuncia si WhatsApp rechaza la expulsión', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock } = moderationFixture(env);
  await plugin.handler(moderationMessage('reporter-1@s.whatsapp.net', 'member@s.whatsapp.net', 'kick-report'), sock, async () => {}, true, '#denuncia @member spam', false);
  const ticket = (await env.dataStore.listReports('group@g.us'))[0].ticket;
  const replies = [];
  await plugin.handler(
    { key: { remoteJid: 'owner@s.whatsapp.net', participant: 'owner@s.whatsapp.net' }, message: { conversation: '' } },
    { ...sock, groupParticipantsUpdate: async () => [{ status: '403' }] }, async text => replies.push(text), false, `#denuncia resolver ${ticket} kick`, true,
  );
  assert.match(replies.at(-1), /No se pudo expulsar/);
  assert.doesNotMatch(replies.at(-1), /privacidad|añadir/);
  assert.equal((await env.dataStore.listReports('group@g.us')).length, 1);
});

test('#herramienta acepta todas las que enseña su propia lista', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock } = moderationFixture(env);
  const replies = [];
  const run = body => plugin.handler(moderationMessage('admin-1@s.whatsapp.net', 'member@s.whatsapp.net'), sock, async text => replies.push(text), true, body, false);
  await run('#herramienta');
  const names = [...replies[0].matchAll(/^(?:✅|❌) `(\w+)`/gmu)].map(match => match[1]);
  assert.equal(names.length, 9);
  for (const name of names) {
    await run(`#herramienta ${name} on`);
    assert.equal(env.store.get().groupFeatures['group@g.us'][name], true, name);
  }
});

test('#denuncia llega al grupo administrativo aunque falle el envío privado al owner', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock, sent } = moderationFixture(env);
  env.store.update(config => { config.groups.admin = 'admin@g.us'; });
  sock.sendMessage = async (chat, content) => {
    if (chat === '573999999999@s.whatsapp.net') throw new Error('owner temporalmente no disponible');
    const id = `admin-fallback-${sent.length + 1}`;
    sent.push({ chat, content, id });
    return { key: { id } };
  };
  const replies = [];
  await plugin.handler(
    moderationMessage('reporter-1@s.whatsapp.net', 'member@s.whatsapp.net', 'report-admin-delivery'),
    sock, async text => replies.push(text), true, '#denuncia @member spam', false,
  );
  assert.ok(sent.some(item => item.chat === 'admin@g.us' && /NUEVA DENUNCIA/.test(item.content.text)));
  assert.ok(sent.filter(item => item.chat === 'admin@g.us').every(item => !/Ticket:/.test(item.content.text)));
  assert.match(replies.at(-1), /Se intentó enviar también al grupo administrativo/);
});

test('#denuncia rechaza reportes contra admins y owner; #advertencia es manual', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock, sent } = moderationFixture(env);
  const replies = [];
  for (const target of ['admin-1@s.whatsapp.net', 'owner@s.whatsapp.net']) {
    await plugin.handler(
      moderationMessage('reporter-1@s.whatsapp.net', target),
      sock, async text => replies.push(text), true, '#denuncia @persona motivo', false,
    );
  }
  assert.ok(replies.every(text => /administrador|propietario/.test(text)));
  assert.equal(sent.length, 0);
  await plugin.handler(
    moderationMessage('admin-1@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, async text => replies.push(text), true, '#advertencia @member respeta las reglas', false,
  );
  const warning = sent.find(item => item.chat === 'group@g.us' && /⚠️ Advertencia/.test(item.content.text || ''));
  assert.ok(warning);
  assert.deepEqual(warning.content.mentions, ['member@s.whatsapp.net']);
  assert.match(warning.content.text, /Motivo:\* respeta las reglas/);
  assert.match(warning.content.text, /Mensaje:\* Por favor, respeta las reglas/);
  const state = await env.dataStore.open('group@g.us');
  assert.equal(env.dataStore.one(state, 'SELECT COUNT(*) AS count FROM warnings').count, 1);
});

test('#advertencia separa el motivo del mensaje personalizado en el aviso y en SQLite', async t => {
  const env = fixture();
  t.after(env.clean);
  const { plugin, sock, sent } = moderationFixture(env);
  const replies = [];
  await plugin.handler(
    moderationMessage('admin-1@s.whatsapp.net', 'member@s.whatsapp.net'),
    sock, async text => replies.push(text), true,
    '#advertencia @member flood | Detente y evita repetirlo',
    false,
  );
  const warning = sent.find(item => /⚠️ Advertencia/.test(item.content.text || ''));
  assert.match(warning.content.text, /Motivo:\* flood/);
  assert.match(warning.content.text, /Mensaje:\* Detente y evita repetirlo/);
  const state = await env.dataStore.open('group@g.us');
  const record = env.dataStore.one(state, 'SELECT reason,message FROM warnings');
  assert.equal(record.reason, 'flood');
  assert.equal(record.message, 'Detente y evita repetirlo');
});

test('herramienta all activa o desactiva todas las herramientas del grupo', async t => {
  const env = fixture();
  t.after(env.clean);
  const plugin = createGroupPlugin({
    store: env.store,
    dataStore: env.dataStore,
    groupAdminCheck: async () => true,
  });
  const replies = [];
  const message = { key: { remoteJid: 'group@g.us', participant: 'admin@s.whatsapp.net' } };
  await plugin.handler(message, {}, async text => replies.push(text), true, '#herramientas all on', false);
  const features = env.store.get().groupFeatures['group@g.us'];
  assert.ok(['welcome', 'goodbye', 'antilink', 'hidetag', 'kick', 'add', 'promote', 'demote', 'antidelete'].every(name => features[name] === true));
  await plugin.handler(message, {}, async text => replies.push(text), true, '#herramienta all off', false);
  assert.ok(Object.values(env.store.get().groupFeatures['group@g.us']).every(value => value === false));
});

test('procesa varias menciones con una operación y una sola respuesta con el resultado', async t => {
  const env = fixture();
  t.after(env.clean);
  const updates = [];
  const replies = [];
  const plugin = createGroupPlugin({
    store: env.store,
    dataStore: env.dataStore,
    groupAdminCheck: async () => true,
    botAdminCheck: async () => true,
  });
  env.store.update(config => { config.groupFeatures['group@g.us'] = { kick: true }; });
  await plugin.handler({
    key: { remoteJid: 'group@g.us', participant: 'admin@s.whatsapp.net' },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: ['one@s.whatsapp.net', 'two@s.whatsapp.net'] } } },
  }, {
    async groupParticipantsUpdate(...args) { updates.push(args); },
  }, async text => replies.push(text), true, '#kick @one @two', false);
  assert.deepEqual(updates, [
    ['group@g.us', ['one@s.whatsapp.net'], 'remove'],
    ['group@g.us', ['two@s.whatsapp.net'], 'remove'],
  ]);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Fuera del grupo[\s\S]*one[\s\S]*two/);
});

test('detecta al bot como administrador usando JID alterno o LID', async () => {
  const { botIsGroupAdmin } = require('../core/accessControl');
  const sock = {
    user: { id: '573001112233:7@s.whatsapp.net', lid: '12345@lid' },
    groupMetadata: async () => ({
      participants: [{ id: '12345@lid', admin: 'admin' }],
    }),
  };
  assert.equal(await botIsGroupAdmin(sock, 'group@g.us'), true);
});

test('nunca permite una acción de grupo contra el propietario', async t => {
  const env = fixture();
  t.after(env.clean);
  const updates = [];
  const replies = [];
  const plugin = createGroupPlugin({
    store: env.store,
    dataStore: env.dataStore,
    ownerCheck: (_key, sender) => sender === 'owner@s.whatsapp.net',
    groupAdminCheck: async () => true,
    botAdminCheck: async () => true,
  });
  env.store.update(config => { config.groupFeatures['group@g.us'] = { kick: true }; });
  await plugin.handler({
    key: { remoteJid: 'group@g.us', participant: 'admin@s.whatsapp.net' },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: ['owner@s.whatsapp.net'] } } },
  }, {
    async groupParticipantsUpdate(...args) { updates.push(args); },
    async sendMessage() {},
  }, async text => replies.push(text), true, '#kick @owner', false);
  assert.equal(updates.length, 0);
  assert.match(replies.at(-1), /Persona protegida/);
});

test('solo el propietario puede ejecutar promote contra el propietario', async t => {
  const env = fixture();
  t.after(env.clean);
  const updates = [];
  const plugin = createGroupPlugin({
    store: env.store,
    dataStore: env.dataStore,
    ownerCheck: (_key, sender) => sender === 'owner@s.whatsapp.net',
    groupAdminCheck: async () => true,
    botAdminCheck: async () => true,
  });
  env.store.update(config => { config.groupFeatures['group@g.us'] = { promote: true }; });
  await plugin.handler({
    key: { remoteJid: 'group@g.us', participant: 'owner@s.whatsapp.net' },
    message: { extendedTextMessage: { contextInfo: { mentionedJid: ['owner@s.whatsapp.net'] } } },
  }, {
    async groupParticipantsUpdate(...args) { updates.push(args); },
    async sendMessage() {},
  }, async () => {}, true, '#promote @owner', true);
  assert.deepEqual(updates, [['group@g.us', ['owner@s.whatsapp.net'], 'promote']]);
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

test('la lista de grupos se cachea y comparte consultas simultáneas', async () => {
  let calls = 0;
  const sock = {
    async groupFetchAllParticipating() {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 5));
      return { 'group@g.us': { id: 'group@g.us', subject: 'Grupo' } };
    },
  };
  const [first, second] = await Promise.all([cachedGroupList(sock), cachedGroupList(sock)]);
  assert.equal(calls, 1);
  assert.equal(first['group@g.us'].subject, 'Grupo');
  assert.equal(second['group@g.us'].id, 'group@g.us');
  await cachedGroupList(sock);
  assert.equal(calls, 1);
});

test('la lista anterior se conserva si Baileys limita una consulta posterior', async () => {
  let fail = false;
  const sock = {
    async groupFetchAllParticipating() {
      if (fail) throw new Error('rate-overlimit');
      return { 'group@g.us': { id: 'group@g.us', subject: 'Grupo estable' } };
    },
  };
  const initial = await cachedGroupList(sock, { ttlMs: 0 });
  fail = true;
  const fallback = await cachedGroupList(sock, { ttlMs: 0 });
  assert.equal(initial['group@g.us'].subject, 'Grupo estable');
  assert.equal(fallback['group@g.us'].subject, 'Grupo estable');
});
