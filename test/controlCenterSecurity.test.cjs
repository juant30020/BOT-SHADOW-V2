'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { ControlCenterDB } = require('../control-center/db');
const { createAuthService } = require('../control-center/auth');
const {
  readJsonBody,
  redactSensitive,
  validateGroupOverridePatch,
  validatePort,
} = require('../control-center/security');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-sec-'));
  let clock = 1_700_000_000_000;
  const db = new ControlCenterDB(path.join(root, 'control-center.sqlite'), { now: () => clock });
  const bootstrapFile = path.join(root, '.panel-initial-password');
  return {
    root,
    db,
    bootstrapFile,
    get clock() { return clock; },
    set clock(v) { clock = v; },
    clean() {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('genera contraseña inicial segura, autentica con cookie y valida CSRF', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  const auth = createAuthService(env.db, {
    now: () => env.clock,
    env: {},
    bootstrapPasswordFile: env.bootstrapFile,
  });
  const init = auth.ensureInitialized();
  assert.equal(init.created, true);
  assert.equal(init.mustChange, true);
  const initialPassword = fs.readFileSync(env.bootstrapFile, 'utf8').trim();
  assert.ok(initialPassword.length >= 16);

  const bad = auth.login({ password: 'wrong-password', ip: '127.0.0.1' });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 401);

  const good = auth.login({ password: initialPassword, ip: '127.0.0.1', userAgent: 'test-suite' });
  assert.equal(good.ok, true);
  assert.match(good.cookie, /HttpOnly/);
  assert.match(good.cookie, /SameSite=Strict/);

  const session = auth.authenticateRequest({ headers: { cookie: `shadow_cc_session=${good.token}` } });
  assert.equal(session.username, 'owner');
  assert.equal(auth.verifyCsrf({ method: 'POST', headers: {} }, session), false);
  assert.equal(auth.verifyCsrf({ method: 'POST', headers: { 'x-csrf-token': 'invalid' } }, session), false);
  assert.equal(auth.verifyCsrf({ method: 'POST', headers: { 'x-csrf-token': good.csrfToken } }, session), true);

  const changed = auth.setPassword('ShadowControl#2026', { actorIp: '127.0.0.1' });
  assert.equal(changed.ok, true);
  assert.equal(fs.existsSync(env.bootstrapFile), false);
  assert.equal(auth.authenticateRequest({ headers: { cookie: `shadow_cc_session=${good.token}` } }), null);
});

test('bloquea intentos repetidos de fuerza bruta con HTTP 429 y caduca sesiones expiradas', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  const auth = createAuthService(env.db, {
    now: () => env.clock,
    env: { SHADOW_PANEL_PASSWORD: 'MiClaveSegura#2026' },
    bootstrapPasswordFile: env.bootstrapFile,
    sessionTtlMs: 60_000,
    loginMaxAttempts: 3,
    loginBlockMs: 120_000,
  });
  auth.ensureInitialized();

  assert.equal(auth.login({ password: 'bad', ip: '10.0.0.5' }).status, 401);
  assert.equal(auth.login({ password: 'bad', ip: '10.0.0.5' }).status, 401);
  const locked = auth.login({ password: 'bad', ip: '10.0.0.5' });
  assert.equal(locked.status, 429);
  assert.equal(auth.login({ password: 'MiClaveSegura#2026', ip: '10.0.0.5' }).status, 429);

  env.clock += 121_000;
  const ok = auth.login({ password: 'MiClaveSegura#2026', ip: '10.0.0.5' });
  assert.equal(ok.ok, true);

  env.clock += 61_000;
  assert.equal(auth.authenticateRequest({ headers: { cookie: `shadow_cc_session=${ok.token}` } }), null);
});

test('redacta claves API, tokens y rechaza entradas malformadas o prototipos', async () => {
  const redacted = redactSensitive({
    apiKey: 'gsk_1234567890abcdef',
    nested: { authorization: 'Bearer super-secret-token', url: 'https://x.test/?token=abc123' },
    password_hash: 'deadbeef',
    safe: 'ok',
  });
  assert.equal(redacted.apiKey, '[redacted]');
  assert.equal(redacted.nested.authorization, '[redacted]');
  assert.doesNotMatch(redacted.nested.url, /abc123/);
  assert.equal(redacted.password_hash, '[redacted]');
  assert.equal(redacted.safe, 'ok');

  assert.equal(validatePort(3737), true);
  assert.equal(validatePort(80), false);
  assert.equal(validatePort(70000), false);

  assert.throws(() => validateGroupOverridePatch({ prefix: 'abcde' }), /Prefijo de grupo inválido/);
  const cleanOverride = validateGroupOverridePatch({ prefix: '!', modules: { ai: false }, tools: { antilink: true } });
  assert.equal(cleanOverride.prefix, '!');

  const oversized = Readable.from([Buffer.alloc(300 * 1024, 97)]);
  oversized.headers = {};
  await assert.rejects(() => readJsonBody(oversized, { maxBytes: 1024 }), { status: 413 });
});
