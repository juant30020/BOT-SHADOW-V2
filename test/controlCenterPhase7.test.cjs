'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ControlCenterDB } = require('../control-center/db');
const { createErrorCenter } = require('../control-center/errors');
const { benchPurgaBurst, benchAiMemory } = require('../scripts/benchmark-optimizations');

test('readRecentLogs lee registros redactando secretos sin exponer claves', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p7-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'logs', 'combined.log'), [
    JSON.stringify({ level: 'info', message: 'Inicio correcto', timestamp: '2026-12-15 10:00:00' }),
    JSON.stringify({ level: 'error', message: 'Fallo Authorization: Bearer my-secret-token', timestamp: '2026-12-15 10:01:00' }),
  ].join('\n'));

  const db = new ControlCenterDB(path.join(root, 'control-center.sqlite'));
  await db.open();
  t.after(() => db.close());

  const ec = createErrorCenter(db, { rootDir: root });
  const logs = ec.readRecentLogs({ file: 'combined', limit: 20 });
  assert.equal(logs.items.length, 2);
  assert.equal(logs.items[0].level, 'error');
  assert.doesNotMatch(logs.items[0].message, /my-secret-token/);
});

test('benchmarks reproducibles de PurgaStore y memoria IA completan sin errores ni pérdida de datos', async () => {
  const purga = await benchPurgaBurst(60);
  assert.equal(purga.saved, 50);
  assert.ok(purga.elapsedMs >= 0);

  const ai = benchAiMemory(40);
  assert.equal(ai.iterations, 40);
  assert.ok(ai.elapsedMs >= 0);
});
