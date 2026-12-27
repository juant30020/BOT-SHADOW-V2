'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { createConnectionMonitor } = require('../core/connectionState');
const { createCrashGuard, EXIT } = require('../utils/crashGuard');
const { DeferredSaver, openDatabaseFile, writeFileAtomicSync } = require('../utils/persistence');
const { IdentityService, cleanName, parseId } = require('../services/identity');
const { loadPlugins, pluginHealth } = require('../core/pluginCatalog');
const { CommandRegistry } = require('../core/commandRegistry');
const { installGroupCache, cachedGroupList, applyParticipants } = require('../utils/groupCache');
const { findParticipant, isBotAdmin, isGroupAdmin } = require('../core/accessControl');
const { identity } = require('../services/identity');
const supervisor = require('../scripts/shadow-supervisor');

const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-engine-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('conexión: los reintentos crecen y solo se olvidan tras un minuto estable', () => {
  let clock = 1_000_000;
  const monitor = createConnectionMonitor({ now: () => clock, random: () => 0 });
  const delays = [];
  for (let i = 0; i < 4; i++) {
    monitor.connecting(); monitor.open(); clock += 1000;
    delays.push(monitor.close(428).delayMs);
  }
  assert.deepEqual(delays, [5000, 10_000, 20_000, 40_000]);
  monitor.open(); clock += 61_000;
  assert.equal(monitor.close(428).delayMs, 5000);
  for (let i = 0; i < 20; i++) monitor.close(503);
  assert.equal(monitor.close(503).delayMs, 5 * 60_000);
});

test('conexión: sesión cerrada, suspensión y conflicto repetido no entran en bucle', () => {
  let clock = 1;
  const make = () => createConnectionMonitor({ now: () => clock, random: () => 0 });
  for (const [code, phase] of [[401, 'logged_out'], [403, 'forbidden'], [411, 'logged_out']]) {
    const monitor = make();
    assert.equal(monitor.close(code).retry, false);
    assert.equal(monitor.snapshot().phase, phase);
  }
  const conflict = make();
  assert.deepEqual([1, 2, 3].map(() => conflict.close(440).delayMs), [60_000, 120_000, 180_000]);
  assert.equal(conflict.close(440).retry, false);
  conflict.resetForManualRetry();
  assert.equal(conflict.close(440).retry, true);
});

test('conexión: el QR se renueva un número limitado de veces y 515 reabre enseguida', () => {
  const monitor = createConnectionMonitor({ random: () => 0 });
  let result;
  let rounds = 0;
  do { monitor.qr('codigo'); result = monitor.close(408, { linked: false }); rounds++; } while (result.retry && rounds < 50);
  assert.equal(rounds, 10);
  assert.equal(monitor.snapshot().phase, 'qr_expired');
  assert.equal(monitor.snapshot().qr, null);
  assert.deepEqual(createConnectionMonitor().close(515, { linked: false }).delayMs, 1000);
});

test('errores no controlados: uno se registra, una ráfaga reinicia y el disco retirado se distingue', () => {
  const run = exists => {
    const exits = [];
    const logged = [];
    const guard = createCrashGuard({
      logger: { error: text => logged.push(text) }, root: __dirname, exit: code => exits.push(code),
      now: () => 5, exists: () => exists, burstLimit: 3,
    });
    return { guard, exits, logged };
  };
  const ok = run(true);
  ok.guard.handle('Prueba', new Error('uno'));
  assert.deepEqual(ok.exits, []);
  assert.match(ok.logged[0], /Prueba: Error: uno/);
  ok.guard.handle('Prueba', 'dos'); ok.guard.handle('Prueba', 'tres'); ok.guard.handle('Prueba', 'cuatro');
  assert.deepEqual(ok.exits, [EXIT.CRASH_LOOP]);
  const gone = run(false);
  gone.guard.checkStorage(); gone.guard.checkStorage();
  assert.deepEqual(gone.exits, []);
  gone.guard.checkStorage();
  assert.deepEqual(gone.exits, [EXIT.STORAGE_LOST]);
});

test('errores no controlados: un registro que falla no provoca un bucle', () => {
  const target = new EventEmitter();
  let calls = 0;
  const guard = createCrashGuard({
    logger: { error() { calls++; target.emit('uncaughtException', new Error('EIO')); throw new Error('EIO'); } },
    root: __dirname, exit() {}, exists: () => true,
  });
  guard.install(target);
  target.emit('uncaughtException', new Error('original'));
  guard.dispose();
  assert.equal(calls, 1);
});

test('guardado: agrupa cambios, escribe entero y conserva lo pendiente si el disco falla', async t => {
  const file = path.join(tmp(t), 'sub', 'datos.json');
  let value = 0;
  let writes = 0;
  const saver = new DeferredSaver({ file, label: 'prueba', debounceMs: 20, maxWaitMs: 200, serialize: () => { writes++; return JSON.stringify({ value }); } });
  for (let i = 1; i <= 50; i++) { value = i; saver.schedule(); }
  await wait(120);
  await saver.flushAsync();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).value, 50);
  assert.ok(writes <= 2, `se escribió ${writes} veces`);
  value = 99; saver.schedule(); saver.close();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).value, 99);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['datos.json']);
});

test('base dañada: se aparta sin borrarla y se recupera la copia diaria', async t => {
  const dir = tmp(t);
  const file = path.join(dir, 'base.sqlite');
  const SQL = await require('sql.js')();
  const db = new SQL.Database();
  db.run('CREATE TABLE x(v); INSERT INTO x VALUES (7);');
  writeFileAtomicSync(file, Buffer.from(db.export()));
  db.close();
  openDatabaseFile(SQL, file, { label: 'prueba' }).close();
  assert.ok(fs.existsSync(`${file}.bak`));
  fs.writeFileSync(file, 'esto no es una base');
  const recovered = openDatabaseFile(SQL, file, { label: 'prueba' });
  assert.equal(recovered.exec('SELECT v FROM x')[0].values[0][0], 7);
  recovered.close();
  assert.ok(fs.readdirSync(dir).some(name => name.includes('.corrupt-')));
});

test('identidad: une LID y teléfono, conserva nombres y no publica el de la agenda', t => {
  const file = path.join(tmp(t), 'identities.json');
  const people = new IdentityService({ file, authDir: null });
  people.learn({ id: '193652324@lid', notify: 'Ana 🌙' });
  people.learn({ id: '573001112233@s.whatsapp.net', name: 'Ana Trabajo' });
  assert.equal(people.same('193652324@lid', '573001112233@s.whatsapp.net'), false);
  people.learn({ id: '193652324@lid', phoneNumber: '573001112233@s.whatsapp.net' });
  assert.equal(people.same('193652324@lid', '573001112233:4@s.whatsapp.net'), true);
  assert.equal(people.publicName('193652324@lid'), 'Ana 🌙');
  assert.equal(people.panelName('573001112233@s.whatsapp.net'), 'Ana Trabajo');
  people.learn({ id: '193652324@lid', notify: '' });
  assert.equal(people.publicName('193652324@lid'), 'Ana 🌙');
  people.close();
  assert.equal(new IdentityService({ file, authDir: null }).publicName('573001112233'), 'Ana 🌙');
  assert.equal(cleanName('+57 300 111 2233'), null);
  assert.equal(cleanName('57300@s.whatsapp.net'), null);
  assert.deepEqual(parseId('1203@g.us'), {});
});

test('permisos: un administrador se reconoce por LID o por teléfono, sin confundir cifras', async () => {
  identity.learn({ id: '88811122233@lid', phoneNumber: '573009998877@s.whatsapp.net' });
  const metadata = { participants: [{ id: '573009998877@s.whatsapp.net', admin: 'admin' }, { id: '44455566677@lid', admin: null }] };
  assert.equal(findParticipant(metadata, '88811122233@lid').admin, 'admin');
  assert.equal(await isGroupAdmin({ groupMetadata: async () => metadata }, 'g@g.us', '88811122233@lid'), true);
  assert.equal(await isGroupAdmin({ groupMetadata: async () => metadata }, 'g@g.us', '44455566677@lid'), false);
  const previous = process.env.BOT_ADMIN_NUMBERS;
  process.env.BOT_ADMIN_NUMBERS = '573009998877,44455566677';
  try {
    assert.equal(isBotAdmin('88811122233@lid'), true);
    assert.equal(isBotAdmin('44455566677@lid'), false, 'las cifras de un LID no son un teléfono');
  } finally {
    if (previous === undefined) delete process.env.BOT_ADMIN_NUMBERS; else process.env.BOT_ADMIN_NUMBERS = previous;
  }
});

test('módulos: uno que no carga queda desactivado y los demás siguen', () => {
  const registry = new CommandRegistry();
  const failures = [];
  loadPlugins(registry, {
    modules: ['bueno', 'roto', 'otro'],
    load(name) {
      if (name.includes('roto')) throw new Error('falla de sintaxis');
      return { id: name, command: name.includes('otro') ? '#otro' : '#bueno', handler() {} };
    },
    onError: (name, error) => failures.push([name, error.message]),
  });
  assert.equal(failures.length, 1);
  assert.match(failures[0][0], /roto/);
  assert.ok(registry.resolve('#bueno'));
  assert.ok(registry.resolve('#otro'));
  assert.ok(pluginHealth().some(item => /roto/.test(item.name) && item.ok === false));
});

test('grupos: los cambios de participantes no vuelven a pedir la lista completa', async () => {
  const make = () => {
    const sock = { ev: new EventEmitter(), full: 0, async groupMetadata(id) { return { id, participants: [] }; } };
    sock.groupFetchAllParticipating = async () => { sock.full++; return { 'a@g.us': { id: 'a@g.us', subject: 'A', participants: [{ id: '1@lid', admin: null }] } }; };
    return sock;
  };
  const first = installGroupCache(make());
  await cachedGroupList(first);
  for (let i = 0; i < 20; i++) first.ev.emit('group-participants.update', { id: 'a@g.us', action: 'add', participants: [`5${i}@lid`] });
  first.ev.emit('group-participants.update', { id: 'a@g.us', action: 'promote', participants: ['1@lid'] });
  const list = await cachedGroupList(first);
  assert.equal(first.full, 1);
  assert.equal(list['a@g.us'].participants.length, 21);
  assert.equal(list['a@g.us'].participants[0].admin, 'admin');
  const second = installGroupCache(make());
  await cachedGroupList(second);
  assert.equal(second.full, 0, 'una reconexión corta aprovecha la lista');
  assert.equal(applyParticipants({ participants: [{ id: '1@lid' }] }, { action: 'remove', participants: [{ id: '1@lid' }] }).participants.length, 0);
});

test('supervisor: comparte los códigos de salida con el bot', () => {
  assert.equal(supervisor.EXIT_RESTART, EXIT.RESTART);
  assert.equal(supervisor.EXIT_STORAGE_LOST, EXIT.STORAGE_LOST);
});
