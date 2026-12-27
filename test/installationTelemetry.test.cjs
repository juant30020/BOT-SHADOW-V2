'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readCpuTotals } = require('../control-center/telemetry');
const { checkInstalledDependencies } = require('../scripts/check-installation');

test('CPU totals suman actividad e idle de todos los núcleos', () => {
  const totals = readCpuTotals([
    { times: { user: 10, nice: 2, sys: 3, idle: 80, irq: 5 } },
    { times: { user: 20, nice: 0, sys: 5, idle: 60, irq: 5 } },
  ]);
  assert.deepEqual(totals, { total: 190, idle: 140, cores: 2 });
});

test('dependencias npm se validan dentro del proyecto y contra package-lock', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-install-check-'));
  try {
    fs.mkdirSync(path.join(root, 'node_modules', 'demo-package'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', 'demo-package', 'package.json'), JSON.stringify({
      name: 'demo-package',
      version: '1.0.0',
    }));
    const packageJson = { dependencies: { 'demo-package': '1.0.0', missing: '1.0.0' } };
    const lockfile = { packages: { 'node_modules/demo-package': { version: '2.0.0' } } };
    const result = checkInstalledDependencies(packageJson, { rootDir: root, lockfile });
    assert.equal(result.find(item => item.dependency === 'demo-package').ok, false);
    assert.equal(result.find(item => item.dependency === 'missing').ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
