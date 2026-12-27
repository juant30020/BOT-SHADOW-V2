'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ALLOWED_SETTINGS,
  SECRET_SETTINGS,
  mask,
  dispatch,
} = require('../scripts/shadow-cli');

test('la consola permite solo configuraciones conocidas', () => {
  assert.equal(ALLOWED_SETTINGS.has('GROQ_API_KEY'), true);
  assert.equal(ALLOWED_SETTINGS.has('WAKAFY_API_KEY'), true);
  assert.equal(ALLOWED_SETTINGS.has('OWNER_NUMBERS'), true);
  assert.equal(ALLOWED_SETTINGS.has('NODE_OPTIONS'), false);
  assert.equal(SECRET_SETTINGS.has('GROQ_API_KEY'), true);
  assert.equal(SECRET_SETTINGS.has('GROQ_MODEL'), false);
});

test('mask oculta claves sensibles sin imprimirlas', () => {
  const oldGroq = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'gsk-super-secret-value';
  const result = mask('GROQ_API_KEY');
  delete process.env.GROQ_API_KEY;
  if (oldGroq !== undefined) process.env.GROQ_API_KEY = oldGroq;
  assert.doesNotMatch(result, /gsk-super-secret-value/);
  assert.doesNotMatch(result, /super-secret-value/);
  assert.match(result, /oculta/);
});

test('la consola rechaza claves pasadas como argumentos de CMD', async () => {
  const output = [];
  const log = console.log;
  console.log = value => output.push(String(value));
  try {
    assert.equal(await dispatch(['set', 'GROQ_API_KEY', 'gsk-sensitive-value']), 1);
  } finally {
    console.log = log;
  }
  assert.match(output.join('\n'), /historial de CMD/);
  assert.doesNotMatch(output.join('\n'), /gsk-sensitive-value/);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { archiveSession } = require('../scripts/shadow-cli');
const { startControlCenter } = require('../control-center');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');

const ROOT = path.resolve(__dirname, '..');
const temporary = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const cli = (state, ...args) => spawnSync(process.execPath, ['scripts/shadow-cli.js', ...args], { cwd: ROOT, encoding: 'utf8', input: '', env: { ...process.env, SHADOW_STATE_DIR: state } });

test('revincular aparta la sesión y nunca la borra', t => {
  const root = temporary(t);
  const authDir = path.join(root, 'auth');
  fs.mkdirSync(authDir); fs.writeFileSync(path.join(authDir, 'creds.json'), 'sesion');
  const kept = archiveSession({ authDir, backupsDir: path.join(root, 'backups'), qrFile: path.join(root, 'qr.txt') });
  assert.equal(fs.existsSync(authDir), false);
  assert.equal(fs.readFileSync(path.join(kept, 'creds.json'), 'utf8'), 'sesion');
});

test('respaldar y restaurar desde la consola; con el bot en marcha se niega', t => {
  const state = temporary(t);
  const file = path.join(state, 'data', 'x.json');
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, 'antes');
  assert.equal(cli(state, 'backup').status, 0);
  fs.writeFileSync(file, 'después');
  fs.writeFileSync(path.join(state, '.shadow-instance.lock'), JSON.stringify({ pid: process.pid }));
  const busy = cli(state, 'restore', 'ultimo');
  assert.equal(busy.status, 1); assert.match(busy.stdout, /Detén SHADOW/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'después');
  fs.unlinkSync(path.join(state, '.shadow-instance.lock'));
  const done = cli(state, 'restore', 'ultimo');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.equal(fs.readFileSync(file, 'utf8'), 'antes');
});

test('panel-reset devuelve el acceso con una clave nueva al arrancar', async t => {
  const root = temporary(t);
  const store = createIntegrationStore(path.join(root, 'i.json')); store.load();
  const options = { dbFile: path.join(root, 'cc.sqlite'), bootstrapPasswordFile: path.join(root, '.pass'), port: 0, store, registry: new CommandRegistry(store) };
  const first = await startControlCenter(options);
  const old = fs.readFileSync(path.join(root, '.pass'), 'utf8').trim();
  await first.stop();
  fs.writeFileSync(path.join(root, '.panel-reset'), '1');
  const second = await startControlCenter(options);
  t.after(() => second.stop());
  const fresh = fs.readFileSync(path.join(root, '.pass'), 'utf8').trim();
  const login = password => fetch(`http://127.0.0.1:${second.listening.port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) }).then(res => res.status);
  assert.notEqual(fresh, old);
  assert.equal(await login(old), 401);
  assert.equal(await login(fresh), 200);
  assert.equal(fs.existsSync(path.join(root, '.panel-reset')), false);
});

test('los lanzadores no leen variables dentro del bloque que las asigna', () => {
  for (const file of fs.readdirSync(ROOT).filter(name => name.endsWith('.bat'))) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(text, /set \/p/i, file);
    assert.match(text, /\r\n/, file);
  }
});
