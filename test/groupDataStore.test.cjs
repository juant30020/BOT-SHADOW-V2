'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { GroupDataStore } = require('../services/groupDataStore');

test('crea una base SQLite independiente por grupo y persiste miembros y parejas', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-group-db-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = new GroupDataStore(root);
  const file = await first.syncGroup('alpha@g.us', {
    subject: 'Grupo Alpha',
    participants: [
      { id: 'a@s.whatsapp.net', notify: 'Ana', admin: 'admin' },
      { id: 'b@s.whatsapp.net', name: 'Beto' },
    ],
  });
  await first.createPair('alpha@g.us', 'a@s.whatsapp.net', 'b@s.whatsapp.net');
  assert.ok(fs.existsSync(file));
  assert.equal((await first.listMembers('alpha@g.us')).length, 2);
  assert.equal((await first.listPairs('alpha@g.us')).length, 1);
  first.close();

  const reopened = new GroupDataStore(root);
  assert.equal(await reopened.hasPair('alpha@g.us', 'b@s.whatsapp.net', 'a@s.whatsapp.net'), true);
  assert.equal((await reopened.listMembers('alpha@g.us'))[0].name || (await reopened.listMembers('alpha@g.us'))[0].notify, 'Ana');
  await reopened.removePair('alpha@g.us', 'a@s.whatsapp.net', 'b@s.whatsapp.net');
  assert.equal((await reopened.listPairs('alpha@g.us')).length, 0);
  reopened.close();
});

test('migra la tabla de advertencias anterior sin perder sus columnas', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-warning-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const group = 'legacy-warning@g.us';
  const store = new GroupDataStore(root);
  const file = store.fileFor(group);
  fs.mkdirSync(root, { recursive: true });
  const SQL = await require('sql.js/dist/sql-wasm-inline.js')();
  const legacy = new SQL.Database();
  legacy.run(`
    CREATE TABLE warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_jid TEXT NOT NULL,
      actor_jid TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    INSERT INTO warnings(target_jid,actor_jid,reason,created_at)
    VALUES('member@s.whatsapp.net','admin@s.whatsapp.net','old warning',1);
  `);
  fs.writeFileSync(file, Buffer.from(legacy.export()));
  legacy.close();

  const state = await store.open(group);
  const warning = store.one(state, 'SELECT reason,message FROM warnings');
  assert.deepEqual(warning, { reason: 'old warning', message: '' });
  await store.addWarning(group, 'member@s.whatsapp.net', 'admin@s.whatsapp.net', 'new', 'Custom message');
  assert.equal(store.one(state, 'SELECT message FROM warnings WHERE reason=?', ['new']).message, 'Custom message');
  store.close();
});

test('persisten silencios, bloqueos con jerarquia, denuncias y advertencias', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-moderation-db-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = 1_000;
  const store = new GroupDataStore(root, { now: () => now });
  const group = 'moderation@g.us';

  await store.addModerationRule(group, {
    targetJid: 'member@s.whatsapp.net', type: 'silence', reason: 'flood', actorJid: 'admin@s.whatsapp.net',
    expiresAt: 2_000,
  });
  await store.addModerationRule(group, {
    targetJid: 'member@s.whatsapp.net', type: 'ban', scope: 'ai', reason: 'abuso', actorJid: 'admin@s.whatsapp.net',
  });
  await store.addModerationRule(group, {
    targetJid: 'member@s.whatsapp.net', type: 'ban', scope: 'downloads', reason: 'abuso',
    actorJid: 'owner@s.whatsapp.net', actorOwner: true, source: 'owner',
  });
  assert.equal((await store.activeModerationRules(group, 'member@s.whatsapp.net', 'silence')).length, 1);
  const partialRevoke = await store.revokeModerationRules(group, 'member@s.whatsapp.net', 'ban', {
    revokedBy: 'admin-2@s.whatsapp.net', scopes: ['ai', 'downloads'],
  });
  assert.deepEqual(partialRevoke, { revoked: 1, remaining: 1 });
  const ownerRevoke = await store.revokeModerationRules(group, 'member@s.whatsapp.net', 'ban', {
    owner: true, revokedBy: 'owner@s.whatsapp.net', scopes: ['downloads'],
  });
  assert.deepEqual(ownerRevoke, { revoked: 1, remaining: 0 });

  const first = await store.createReport(group, 'member@s.whatsapp.net', 'reporter-1@s.whatsapp.net', 'spam');
  assert.equal(first.count, 1);
  assert.equal((await store.createReport(group, 'member@s.whatsapp.net', 'reporter-1@s.whatsapp.net', 'spam')).duplicate, true);
  assert.equal((await store.createReport(group, 'member@s.whatsapp.net', 'reporter-2@s.whatsapp.net', 'insulto')).count, 2);
  const third = await store.createReport(group, 'member@s.whatsapp.net', 'reporter-3@s.whatsapp.net', 'acoso');
  assert.equal(third.silenced, true);
  await store.linkReportMessage(group, 'admin@g.us', 'report-announcement-1', third.ticket);
  assert.equal(await store.reportTicketForMessage(group, 'admin@g.us', 'report-announcement-1'), third.ticket);
  assert.equal((await store.activeModerationRules(group, 'member@s.whatsapp.net', 'silence')).length, 2);
  await store.addWarning(group, 'member@s.whatsapp.net', 'admin@s.whatsapp.net', 'flood', 'Detente y evita repetirlo');
  assert.equal((await store.listReports(group)).length, 3);
  assert.deepEqual(await store.moderationSummary(group, now), {
    activeSilences: 2,
    activeBans: 0,
    openReports: 3,
    recentReports: 3,
    recentWarnings: 1,
  });

  now = 2_000;
  assert.equal((await store.activeModerationRules(group, 'member@s.whatsapp.net', 'silence')).length, 1);
  store.close();

  const reopened = new GroupDataStore(root, { now: () => now });
  const report = await reopened.findReport(third.ticket);
  assert.equal(report.target_jid, 'member@s.whatsapp.net');
  assert.equal(await reopened.reportTicketForMessage(group, 'admin@g.us', 'report-announcement-1'), third.ticket);
  const state = await reopened.open(group);
  assert.equal(reopened.one(state, 'SELECT COUNT(*) AS count FROM warnings').count, 1);
  assert.equal(reopened.one(state, 'SELECT message FROM warnings').message, 'Detente y evita repetirlo');
  reopened.close();
});
