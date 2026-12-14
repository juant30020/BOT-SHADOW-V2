'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { acquire, isAlive, InstanceLockError } = require('../utils/instanceLock');

test('el bloqueo impide una segunda instancia viva y libera el PID propio', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = acquire(root);
  assert.equal(isAlive(process.pid), true);
  assert.throws(() => acquire(root), InstanceLockError);
  first.release();
  assert.equal(fs.existsSync(first.file), false);
});

test('no sobrescribe bloqueos obsoletos ni dañados automáticamente', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-lock-stale-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, '.shadow-instance.lock');
  const stale = JSON.stringify({ pid: 0, startedAt: 'test' });
  fs.writeFileSync(file, stale);
  assert.throws(() => acquire(root), /PID válido/);
  assert.equal(fs.readFileSync(file, 'utf8'), stale);

  fs.writeFileSync(file, '{invalid');
  assert.throws(() => acquire(root), /dañado/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{invalid');
});
