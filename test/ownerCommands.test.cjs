'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createIntegrationStore } = require('../config/integration');

function loadOwnerPlugin(tempRoot) {
  const store = createIntegrationStore(path.join(tempRoot, 'integration.json'));
  store.load();
  const settingsProxy = {
    STICKER_SECONDS: { min: 5, max: 30, owner: 20, member: 12 },
    getSetting: name => store.get().settings[name],
    setSetting: (name, value) => store.update(next => { next.settings[name] = value; }),
    allowGroup: id => {
      const allowed = store.get().settings.allowedGroups;
      if (allowed.includes(id)) return false;
      store.update(next => { next.settings.allowedGroups = [...allowed, id]; });
      return true;
    },
    removeGroup: id => {
      const allowed = store.get().settings.allowedGroups;
      if (!allowed.includes(id)) return false;
      store.update(next => { next.settings.allowedGroups = allowed.filter(v => v !== id); });
      return true;
    },
    stickerSeconds: owner => {
      const own = store.get().settings.stickerSeconds || 20;
      return owner || store.get().settings.longForAll ? own : Math.min(own, 12);
    },
  };

  const filename = require.resolve('../plugins/owner');
  const localRequire = createRequire(filename);
  const mod = { exports: {} };
  const deps = {
    '../utils/logger': { info() {}, error() {}, warn() {} },
    '../config/integration': { integrationStore: store },
    '../config/settings': settingsProxy,
    './menu': { handler: async (_m, _s, reply) => reply('MENU-OWNER-OK') },
  };
  const fn = vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', '__dirname'], { filename });
  fn(id => deps[id] ?? localRequire(id), mod, path.dirname(filename));
  return { plugin: mod.exports, store };
}

test('comandos de propietario (#grupos, #privado, #limite, #listagrupos, #permitir, #quitar, #paquete, #duracion, #menu-owner)', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-owner-cmd-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { plugin, store } = loadOwnerPlugin(root);

  const replies = [];
  const reply = async txt => replies.push(txt);
  const msg = { key: { remoteJid: 'owner@s.whatsapp.net' } };
  const sock = {
    async groupFetchAllParticipating() {
      return {
        '111@g.us': { id: '111@g.us', subject: 'Grupo Alfa' },
        '222@g.us': { id: '222@g.us', subject: 'Grupo Beta' },
      };
    },
  };

  await plugin.handler(msg, sock, reply, false, '#grupos off');
  assert.equal(store.get().settings.groups, false);
  await plugin.handler(msg, sock, reply, false, '#grupos off');
  assert.match(replies.at(-1), /Sin cambios/);
  await plugin.handler(msg, sock, reply, false, '#grupos on');
  assert.equal(store.get().settings.groups, true);

  await plugin.handler(msg, sock, reply, false, '#privado off');
  assert.equal(store.get().settings.private, false);
  await plugin.handler(msg, sock, reply, false, '#limite on');
  assert.equal(store.get().settings.rateLimit, true);

  await plugin.handler(msg, sock, reply, false, '#listagrupos');
  assert.match(replies.at(-1), /Grupo Alfa/);

  await plugin.handler(msg, sock, reply, false, '#permitir 1');
  assert.deepEqual(store.get().settings.allowedGroups, ['111@g.us']);
  await plugin.handler(msg, sock, reply, false, '#quitar 1');
  assert.deepEqual(store.get().settings.allowedGroups, []);

  await plugin.handler(msg, sock, reply, false, '#paquete "Shadow" "Juan"');
  assert.equal(store.get().settings.packName, 'Shadow');
  assert.equal(store.get().settings.packAuthor, 'Juan');
  await plugin.handler(msg, sock, reply, false, '#paquete "Shadow" +n');
  assert.equal(store.get().settings.packAuthor, null);
  await plugin.handler(msg, sock, reply, false, '#paquete reset');
  assert.equal(store.get().settings.packName, null);

  await plugin.handler(msg, sock, reply, false, '#duracion 25');
  assert.equal(store.get().settings.stickerSeconds, 25);
  await plugin.handler(msg, sock, reply, false, '#duracion todos on');
  assert.equal(store.get().settings.longForAll, true);
  await plugin.handler(msg, sock, reply, false, '#duracion 2');
  assert.match(replies.at(-1), /Duración inválida/);

  await plugin.handler(msg, sock, reply, false, '#menu-owner');
  assert.equal(replies.at(-1), 'MENU-OWNER-OK');
});
