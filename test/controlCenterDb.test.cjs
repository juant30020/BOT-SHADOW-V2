'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ControlCenterDB, DEFAULT_PANEL_SETTINGS } = require('../control-center/db');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-db-'));
  let clock = 1_700_000_000_000;
  const db = new ControlCenterDB(path.join(root, 'control-center.sqlite'), {
    now: () => clock,
    saveDebounceMs: 10,
  });
  return {
    root,
    db,
    get clock() { return clock; },
    set clock(v) { clock = v; },
    clean() {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('crea la base independiente, aplica migraciones idempotentes y valores por defecto seguros', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  const settings = env.db.getAllSettings();
  assert.equal(settings.port, DEFAULT_PANEL_SETTINGS.port);
  assert.equal(settings.port, 3737);
  assert.equal(settings.host, '127.0.0.1');
  assert.equal(settings.lanEnabled, false);

  env.db.close();
  const reopened = new ControlCenterDB(path.join(env.root, 'control-center.sqlite'));
  await reopened.open();
  t.after(() => reopened.close());
  assert.equal(reopened.all('SELECT * FROM schema_migrations').length, 1);
});

test('aisla configuraciones independientes por grupo y persiste tras reabrir', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  env.db.setGroupOverride('111@g.us', { prefix: '!', modules: { ai: false }, antilink: true });
  env.db.setGroupOverride('222@g.us', { prefix: '.', modules: { ai: true }, antilink: false });

  env.db.setGroupOverride('111@g.us', { prefix: '?', modules: { ai: false }, antilink: true });
  assert.equal(env.db.getGroupOverride('222@g.us').config.prefix, '.');
  assert.equal(env.db.getGroupOverride('222@g.us').config.modules.ai, true);

  env.db.close();
  const reopened = new ControlCenterDB(path.join(env.root, 'control-center.sqlite'));
  await reopened.open();
  t.after(() => reopened.close());
  assert.equal(reopened.getGroupOverride('111@g.us').config.prefix, '?');
  assert.equal(reopened.getGroupOverride('222@g.us').config.prefix, '.');
});

test('deduplica errores por huella, mantiene frecuencia y transiciones de estado', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  const first = env.db.recordError({
    fingerprint: 'fp-1',
    correlationId: 'corr-1',
    level: 'error',
    module: 'downloads',
    groupJid: '111@g.us',
    errorType: 'DownloadError',
    message: 'Timeout en proveedor',
    context: { command: '#play' },
  });
  assert.equal(first.count, 1);
  assert.equal(first.status, 'open');

  env.clock += 5000;
  const second = env.db.recordError({
    fingerprint: 'fp-1',
    correlationId: 'corr-2',
    level: 'error',
    module: 'downloads',
    groupJid: '111@g.us',
    errorType: 'DownloadError',
    message: 'Timeout en proveedor',
  });
  assert.equal(second.id, first.id);
  assert.equal(second.count, 2);

  const resolved = env.db.updateErrorStatus(first.id, 'resolved');
  assert.equal(resolved.status, 'resolved');
  assert.ok(resolved.resolved_at);

  const reopened = env.db.recordError({
    fingerprint: 'fp-1',
    correlationId: 'corr-3',
    level: 'error',
    module: 'downloads',
    errorType: 'DownloadError',
    message: 'Reapareció el error',
  });
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.count, 3);
});

test('registra contactos, descargas, permisos, auditoría y poda por retención', async t => {
  const env = fixture();
  t.after(() => env.clean());
  await env.db.open();

  env.db.upsertContact({ jid: '573001112233@s.whatsapp.net', phone: '573001112233', name: 'Ana', groupJid: '111@g.us', isCommand: true });
  env.db.upsertContact({ jid: '573001112233@s.whatsapp.net', phone: '573001112233', name: 'Ana', groupJid: '222@g.us', isCommand: false });
  const contact = env.db.getContact('573001112233@s.whatsapp.net');
  assert.equal(contact.messageCount, 2);
  assert.equal(contact.commandCount, 1);
  assert.deepEqual(contact.groups, ['111@g.us', '222@g.us']);

  env.db.setUserPermission('573001112233@s.whatsapp.net', { role: 'moderator', permissions: { ai: true }, blocked: false });
  assert.equal(env.db.getUserPermission('573001112233@s.whatsapp.net').role, 'moderator');

  env.db.recordDownload({ platform: 'youtube', command: 'play', queryOrUrl: 'test song', title: 'Test', status: 'ok', latencyMs: 420 });
  env.db.recordPerfSample({ kind: 'command', name: '#s', module: 'stickers', durationMs: 120, ok: true });
  env.db.recordAudit({ actor: 'owner', action: 'update_setting', target: 'port', details: { port: 3737 } });
  env.db.flush();

  assert.equal(env.db.listDownloads().total, 1);
  assert.equal(env.db.queryPerfSamples().length, 1);
  assert.equal(env.db.listAudit().length, 1);
});
