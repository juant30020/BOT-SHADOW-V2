'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ControlCenterDB } = require('../control-center/db');
const { createTelemetryService, summarizeSamples } = require('../control-center/telemetry');
const { createErrorCenter } = require('../control-center/errors');
const { createControlCenterBridge } = require('../control-center/bridge');
const { createIntegrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-rt-'));
  const db = new ControlCenterDB(path.join(root, 'control-center.sqlite'));
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();
  const registry = new CommandRegistry(store);
  registry.register({ id: 'sticker', command: '#s', aliases: ['#sticker'], handler() {} });
  return {
    root,
    db,
    store,
    registry,
    clean() {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('calcula percentiles reales p50/p95/p99 y snapshot del sistema sin datos inventados', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  const summary = summarizeSamples([
    { duration_ms: 10, ok: true },
    { duration_ms: 20, ok: true },
    { duration_ms: 30, ok: true },
    { duration_ms: 40, ok: true },
    { duration_ms: 100, ok: false },
  ]);
  assert.equal(summary.count, 5);
  assert.equal(summary.okCount, 4);
  assert.equal(summary.errorCount, 1);
  assert.equal(summary.minMs, 10);
  assert.equal(summary.maxMs, 100);
  assert.equal(summary.p50Ms, 30);
  assert.equal(summary.p95Ms, 100);

  const telemetry = createTelemetryService(env.db, { rootDir: env.root });
  telemetry.start(() => ({ queuePending: 0, whatsappConnected: false }), 60_000);
  t.after(() => telemetry.stop());

  telemetry.recordMessage();
  telemetry.recordCommand({ command: '#s', module: 'stickers', groupJid: '123@g.us', durationMs: 45, ok: true });
  env.db.flush();

  const snap = telemetry.systemSnapshot({ queuePending: 2, whatsappConnected: true });
  assert.equal(snap.nodeVersion, process.version);
  assert.equal(snap.totals.messages, 1);
  assert.equal(snap.totals.commands, 1);
  assert.equal(snap.whatsappConnected, true);
  assert.ok(snap.cpu.systemPercent >= 0 && snap.cpu.systemPercent <= 100);
  assert.ok(snap.cpu.processPercent >= 0 && snap.cpu.processPercent <= 100);
  assert.ok(snap.memory.rssBytes > 0);
});

test('error center redacta secretos, agrupa por huella y genera diagnósticos seguros', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  const telemetry = createTelemetryService(env.db);
  const errorCenter = createErrorCenter(env.db, {
    telemetry,
    env: { GROQ_API_KEY: '', GROQ_MODEL: '' },
    store: env.store,
    rootDir: env.root,
  });

  const saved = errorCenter.capture({
    module: 'ai',
    errorType: 'AIProviderError',
    message: 'Falló Authorization: Bearer secret-xyz y key gsk_1234567890abcdef',
    context: { apiKey: 'gsk_secret' },
  });
  assert.doesNotMatch(saved.message, /secret-xyz|gsk_1234567890abcdef/);
  assert.equal(saved.context.apiKey, '[redacted]');

  const diagnostics = errorCenter.runDiagnostics({ whatsappConnected: false });
  assert.ok(diagnostics.some(d => d.code === 'missing_groq_key'));
  assert.ok(diagnostics.some(d => d.code === 'missing_whatsapp_creds'));
});

test('bridge integra sesión única sin crear segundo socket y resuelve overrides por grupo', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  const telemetry = createTelemetryService(env.db);
  const errorCenter = createErrorCenter(env.db, { telemetry, store: env.store, rootDir: env.root });
  const bridge = createControlCenterBridge({
    db: env.db,
    telemetry,
    errorCenter,
    store: env.store,
    registry: env.registry,
  });

  bridge.attachRuntime({
    getSession: () => ({
      connected: true,
      sock: {
        user: { id: '573001234567:1@s.whatsapp.net' },
        async groupFetchAllParticipating() {
          return {
            '111@g.us': { id: '111@g.us', subject: 'Grupo Uno', participants: [{ id: 'a@s.whatsapp.net', admin: 'admin' }] },
            '222@g.us': { id: '222@g.us', subject: 'Grupo Dos', participants: [{ id: 'b@s.whatsapp.net' }] },
          };
        },
      },
    }),
    getReconnectAttempts: () => 0,
  });

  const status = bridge.getStatus();
  assert.equal(status.whatsapp.connected, true);
  assert.equal(status.whatsapp.phoneNumber, '573001234567');

  env.db.setGroupOverride('111@g.us', { prefix: '!', blocked: true });
  const groups = await bridge.listGroups();
  assert.equal(groups.length, 2);
  const g1 = groups.find(g => g.jid === '111@g.us');
  const g2 = groups.find(g => g.jid === '222@g.us');
  assert.equal(g1.blocked, true);
  assert.equal(g2.blocked, false);
  assert.equal(bridge.getGroupEffectiveConfig('111@g.us').effective.prefix, '!');
  assert.equal(bridge.getGroupEffectiveConfig('222@g.us').effective.prefix, '#');
});
