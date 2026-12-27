'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const idle = () => new Promise(resolve => setImmediate(resolve));
const noop = () => {};
const firstChat = '100@s.whatsapp.net';
const otherChat = '200@s.whatsapp.net';

function message(id, chat = firstChat, time = Date.now()) {
  return {
    key: { id, remoteJid: chat, fromMe: false },
    message: { conversation: '#s' },
    messageTimestamp: Math.floor(time / 1000),
  };
}

async function startBot(onCommand = noop, { moderationRules = [], groupObserver = null } = {}) {
  const { makeEventBuffer, proto } = await import('@whiskeysockets/baileys');
  const startTime = Date.now();
  let now = startTime;
  let reconnect;
  let socket;
  const handled = [];
  const sent = [];
  const errors = [];
  const plugin = {
    command: '#s',
    aliases: ['#s+a'],
    handler(msg, sock, ...args) {
      handled.push(msg.key);
      return onCommand(msg, sock, ...args);
    },
  };
  const baileys = {
    proto,
    default() {
      socket = {
        ev: makeEventBuffer({ debug: noop, trace: noop, warn: noop }), ws: new EventEmitter(),
        sendMessage(jid, content) { sent.push({ socket: this, jid, content }); },
        relayMessage(jid, content) { sent.push({ socket: this, jid, content }); },
        groupMetadata: () => new Promise(() => {}),
      };
      return socket;
    },
    Browsers: { ubuntu: noop },
    DisconnectReason: { connectionLost: 408, loggedOut: 401, restartRequired: 515 },
    makeCacheableSignalKeyStore: noop,
    useMultiFileAuthState: async () => ({ state: { creds: { registered: true } }, saveCreds: noop }),
    fetchLatestBaileysVersion: async () => ({ version: [2, 0, 0] }),
  };
  const modules = {
    fs: { unlinkSync: noop, rmSync: noop },
    path,
    pino: () => ({}),
    'qrcode-terminal': {},
    './config/settings': { isChatAllowed: () => true, getSetting: () => false },
    './config/env': { loadEnv: noop },
    './config/owner': { OWNERS: [], isOwnerMessage: () => false },
    './core/commandRegistry': (() => {
      const { CommandRegistry, commandName } = require('../core/commandRegistry');
      return { commandName, commandRegistry: new CommandRegistry({ get: () => ({ prefixes: ['#'], aliases: {} }) }) };
    })(),
    './core/pluginCatalog': {
      loadPlugins(registry) {
        registry.clear();
        registry.register(plugin);
        return { purgaPlugin: null, groupPlugin: groupObserver ? { observeMessage: groupObserver } : null };
      },
    },
    './core/accessControl': { canUseModule: () => true },
    './notifications/service': { notifications: { notify: noop, setSocket: noop } },
    './utils/baileys': { loadBaileys: async () => baileys },
    './utils/common': require('../utils/common'),
    './utils/ffmpegQueue': { installFluentFfmpegQueue: noop, ffmpegQueueState: () => ({ waiting: 0 }) },
    './services/downloadService': { downloadService: { queue: { waiting: [] } } },
    './utils/groupCache': require('../utils/groupCache'),
    './utils/linkMedia': { findLink: () => false },
    './utils/logger': { info: noop, warn: noop, error: msg => errors.push(msg) },
    './utils/pendingProgress': { installPendingProgress: noop },
    './utils/quietSignal': { installQuietSignal: noop },
    './utils/rateLimit': {
      checkRateLimit: () => ({ limited: false }), HEAVY_COMMANDS: new Set(), STICKER_COMMANDS: new Set(),
    },
    './utils/sendLimiter': require('../utils/sendLimiter'),
    './utils/soundSticker': { installSoundStickerSupport: noop, rememberSoundSticker: noop },
    './utils/tempCleaner': { startTempCleaner: noop },
    './core/dialogService': { ...require('../core/dialogService'), dialogService: { render: (_type, text) => text } },
    './config/integration': {
      integrationStore: {
        get: () => ({ providers: { ai: 'groq', downloads: 'wakafy' } }),
      },
    },
    './services/aiQuota': { aiQuota: { close: noop } },
    './services/identity': { identity: { learnMessage: noop, learn: noop } },
    './core/connectionState': require('../core/connectionState'),
    './utils/crashGuard': { createCrashGuard: () => ({ install: noop }), EXIT: { STOP: 42, RESTART: 43 } },
    './config/paths': { STATE_DIR: root, AUTH_DIR: root, QR_FILE: 'qr.txt', LOG_DIR: root, DATA_DIR: root, BACKUPS_DIR: root },
    './utils/instanceLock': {
      acquire: () => ({ release: noop }),
    },
    './control-center': {
      startControlCenter: async () => ({ bridge: {}, stop: async () => {} }),
    },
    './services/aiProvider': {
      runWithAiContext: (_ctx, fn) => fn(),
    },
    './services/groupDataStore': {
      groupDataStore: {
        syncGroup: async () => {},
        recordMessage: async () => {},
        activeModerationRules: async () => moderationRules,
      },
    },
  };
  vm.runInNewContext(indexSource, {
    __dirname: root,
    require(id) {
      if (id.startsWith('./plugins/')) return id === './plugins/stickers' ? plugin : {};
      if (!Object.hasOwn(modules, id)) throw new Error(`Dependencia sin simular: ${id}`);
      return modules[id];
    },
    Date: class extends Date { static now() { return now; } },
    process: { env: {}, on: noop },
    console: { log: noop },
    setTimeout(fn) { reconnect = fn; return 1; },
    clearTimeout: noop,
    setInterval: () => ({}),
  }, { filename: 'index.js' });
  await idle();
  function checkConnection() {
    assert.deepEqual(errors, []);
    socket.ev.emit('connection.update', { connection: 'open' });
  }
  function disconnect(statusCode) {
    socket.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { statusCode } } });
    socket.ev.destroy();
    if (statusCode === 401) {
      assert.match(errors.shift(), /cerró la sesión/);
      while (errors.length) errors.shift();
    }
  }
  async function reopenAfter(ms) {
    const previous = socket;
    now += ms;
    reconnect();
    await idle();
    checkConnection();
    assert.notEqual(previous, socket);
  }
  checkConnection();
  return {
    handled,
    sent,
    disconnect,
    reopenAfter,
    startTime,
    get socket() { return socket; },
    async deliver(type, ...messages) {
      socket.ev.emit('messages.upsert', { messages, type });
      await idle();
      assert.deepEqual(errors, []);
    },
    async reconnectAfter(ms, statusCode = 408) {
      disconnect(statusCode);
      await reopenAfter(ms);
    },
  };
}

test('un 428 conserva el comando almacenado en el búfer hasta la reconexión', async () => {
  const sockets = [];
  const bot = await startBot((msg, sock) => sockets.push(sock));
  const command = message('buffered');
  bot.socket.ev.buffer();
  await bot.deliver('notify', command);
  bot.disconnect(428);
  await idle();
  assert.deepEqual(bot.handled, []);
  await bot.reopenAfter(5_000);
  await idle();
  assert.deepEqual(bot.handled, [command.key]);
  assert.equal(sockets[0], bot.socket);
  await bot.deliver('append', command);
  assert.deepEqual(bot.handled, [command.key]);
});

for (const statusCode of [428, 401]) {
  test(`un envío pendiente después de un cierre ${statusCode} respeta la sesión`, async () => {
    const bot = await startBot();
    const previous = bot.socket;
    const content = { sticker: Buffer.from('resultado') };
    bot.disconnect(statusCode);
    const sending = previous.sendMessage(firstChat, content);
    await idle();
    assert.deepEqual(bot.sent, []);
    if (statusCode === 428) await bot.reopenAfter(5_000);
    await sending;
    const expected = statusCode === 428 ? [{ socket: bot.socket, jid: firstChat, content }] : [];
    assert.deepEqual(bot.sent, expected);
  });
}

for (const type of ['notify', 'append']) {
  test(`el comando recuperado con ${type} después de un aviso cifrado se ejecuta una sola vez`, async () => {
    const bot = await startBot();
    const command = message('retry');
    await bot.deliver('notify', { ...command, message: null, messageStubType: 2 });
    assert.equal(bot.handled.length, 0);
    await bot.deliver(type, command);
    await bot.deliver('notify', command);
    assert.deepEqual(bot.handled, [command.key]);
  });
}

test('dos chats pueden enviar comandos con el mismo identificador', async () => {
  const bot = await startBot();
  const first = message('shared');
  const second = message('shared', otherChat);
  await bot.deliver('notify', first, second);
  assert.deepEqual(bot.handled, [first.key, second.key]);
});

test('cada comando recibe reacción de ejecución y confirmación', async () => {
  const bot = await startBot();
  const command = message('reactions');
  await bot.deliver('notify', command);
  assert.equal(command.__shadowReaction, '✅');
});

test('un usuario con #ban en el comando no llega al plugin', async () => {
  const bot = await startBot(noop, { moderationRules: [{ scope: 's' }] });
  const command = message('banned-command', 'group@g.us');
  command.key.participant = 'member@s.whatsapp.net';
  await bot.deliver('notify', command);
  assert.deepEqual(bot.handled, []);
});

test('un mensaje interceptado por silencio no llega al dispatcher de comandos', async () => {
  const bot = await startBot(noop, { groupObserver: async () => true });
  const command = message('silenced-command', 'group@g.us');
  command.key.participant = 'member@s.whatsapp.net';
  await bot.deliver('notify', command);
  assert.deepEqual(bot.handled, []);
  assert.equal(bot.sent.some(item => item.content.text), false);
});

test('un comando que solo devuelve uso o error termina con reacción de fallo', async () => {
  const bot = await startBot((_message, _sock, _reply) => _reply('Uso: #s imagen o video'));
  const command = message('usage-error');
  await bot.deliver('notify', command);
  assert.equal(command.__shadowActionFailed, true);
  assert.equal(command.__shadowReaction, '❌');
});

test('recupera una sola vez el video que el búfer entrega únicamente en el historial reciente', async () => {
  const bot = await startBot();
  const { proto } = await import('@whiskeysockets/baileys');
  const { RECENT, ON_DEMAND, FULL } = proto.HistorySync.HistorySyncType;
  const video = message('video');
  video.message = { videoMessage: { caption: '#s+a' } };
  const history = (syncType, messages) => bot.socket.ev.emit('messaging-history.set', {
    syncType, messages, chats: [], contacts: [],
  });
  history(ON_DEMAND, [message('pedido')]);
  history(FULL, [message('completo')]);
  bot.socket.ev.buffer();
  history(RECENT, [message('anterior', firstChat, bot.startTime - 5000), video]);
  await bot.deliver('notify', video);
  assert.deepEqual(bot.handled, []);
  bot.socket.ev.flush();
  await idle();
  assert.deepEqual(bot.handled, [video.key]);
  await bot.deliver('append', video);
  assert.deepEqual(bot.handled, [video.key]);
});

function videoMessage(id, caption, parent, associationType = 5) {
  const msg = message(id);
  msg.message = { videoMessage: { caption } };
  if (parent) {
    msg.message.messageContextInfo = { messageAssociation: { parentMessageKey: { id: parent }, associationType } };
    msg.message = { associatedChildMessage: { message: msg.message } };
  }
  return msg;
}

for (const childFirst of [true, false]) {
  test(`el video SD y su copia HD producen un sticker aunque llegue primero ${childFirst ? 'HD' : 'SD'}`, async () => {
    const bot = await startBot();
    const parent = videoMessage('sd', '#s+a');
    const child = videoMessage('hd', '#s+a', 'sd');
    const [first, second] = childFirst ? [child, parent] : [parent, child];
    await bot.deliver('notify', first);
    await bot.deliver('append', second, first);
    assert.deepEqual(bot.handled, [first.key]);
  });
}

test('acepta una descripción exclusiva de HD y los videos independientes que comparten un álbum', async () => {
  const bot = await startBot();
  const child = videoMessage('hd', '#s+a', 'sd');
  const orphan = videoMessage('sin-enlace', '#s+a');
  orphan.message.videoMessage.contextInfo = { pairedMediaType: 2 };
  orphan.message = { limitSharingMessage: { message: orphan.message } };
  const album = ['a', 'b'].map(id => videoMessage(id, '#s+a', 'album', 1));
  const other = videoMessage('otra-asociacion', '#s+a', 'sd', 14);
  await bot.deliver('notify', videoMessage('sd', ''), child, orphan, ...album, other);
  assert.deepEqual(bot.handled, [child, orphan, ...album, other].map(m => m.key));
});

test('tras una desconexión larga se reciben los comandos pendientes del proceso actual', async () => {
  const bot = await startBot();
  await bot.reconnectAfter(20 * 60_000);
  const duringOutage = message('offline', firstChat, bot.startTime + 60_000);
  const beforeStartup = message('stale', firstChat, bot.startTime - 180_000);
  await bot.deliver('append', beforeStartup, duringOutage);
  assert.deepEqual(bot.handled, [duringOutage.key]);
});

test('un grupo sin metadatos disponibles puede ejecutar un comando', async () => {
  const bot = await startBot();
  const command = message('group', '123@g.us');
  command.key.participant = firstChat;
  await bot.deliver('notify', command);
  assert.deepEqual(bot.handled, [command.key]);
});

for (const [statusCode, scenario] of [
  [408, 'una reconexión continúa el lote en el socket de la misma cuenta'],
  [401, 'una desvinculación descarta el lote anterior antes de usar la nueva cuenta'],
]) {
  test(scenario, async () => {
    let resume;
    const pause = new Promise(resolve => { resume = resolve; });
    const sockets = [];
    const bot = await startBot((msg, socket) => {
      sockets.push(socket);
      if (msg.key.id === 'first') return pause;
    });
    const previous = bot.socket;
    const first = message('first');
    const second = message('second');
    await bot.deliver('notify', first, second);
    assert.deepEqual(bot.handled, [first.key]);
    assert.equal(sockets[0], previous);

    if (statusCode === 408) await bot.reconnectAfter(5_000, statusCode);
    else bot.disconnect(statusCode);
    resume();
    await idle();
    if (statusCode === 401) {
      assert.deepEqual(bot.handled, [first.key]);
      await bot.deliver('notify', second);
      assert.equal(sockets[1], undefined);
      assert.equal(bot.socket, previous);
      return;
    }
    assert.deepEqual(bot.handled, [first.key, second.key]);
    assert.equal(sockets[1], bot.socket);
  });
}
