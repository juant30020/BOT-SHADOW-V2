'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inspectUpdate, isProtected, applyUpdate } = require('../utils/safeUpdate');

function gitMock({ dirty = '', fetch = 0, counts = '0\t1\n', files = '', merge = 0 } = {}) {
  const calls = [];
  const runner = (bin, args) => {
    calls.push([bin, args]);
    const key = args.join(' ');
    if (key === 'rev-parse --is-inside-work-tree') return { status: 0, stdout: 'true\n' };
    if (key === 'branch --show-current') return { status: 0, stdout: 'feature/la-purga\n' };
    if (key === 'config --get branch.feature/la-purga.remote') return { status: 0, stdout: 'origin\n' };
    if (key === 'rev-parse --abbrev-ref --symbolic-full-name @{u}') return { status: 0, stdout: 'origin/feature/la-purga\n' };
    if (key === 'status --porcelain=v1 -z') return { status: 0, stdout: dirty };
    if (key === 'fetch --quiet origin') return { status: fetch, stdout: '' };
    if (key === 'rev-list --left-right --count HEAD...origin/feature/la-purga') return { status: 0, stdout: counts };
    if (key === 'diff --name-only --no-renames -z HEAD..origin/feature/la-purga') return { status: 0, stdout: files };
    if (key === 'rev-parse HEAD') return { status: 0, stdout: 'old-head\n' };
    if (key === 'merge --ff-only origin/feature/la-purga') return { status: merge, stdout: '' };
    if (key === 'diff --quiet old-head origin/feature/la-purga -- package.json package-lock.json') return { status: 0, stdout: '' };
    if (key === 'diff --quiet old-head HEAD -- package.json package-lock.json') return { status: 0, stdout: '' };
    throw new Error(`Llamada Git no prevista: ${key}`);
  };
  return { runner, calls };
}

test('acepta una actualización normal solo desde origin', () => {
  const mock = gitMock(); const result = inspectUpdate(mock.runner);
  assert.equal(result.state, 'available'); assert.equal(result.target, 'origin/feature/la-purga');
  assert.ok(mock.calls.some(([, args]) => args.join(' ') === 'fetch --quiet origin'));
});
test('cancela con modificaciones locales antes de acceder a la red', () => {
  const mock = gitMock({ dirty: ' M index.js\0' }); assert.equal(inspectUpdate(mock.runner).state, 'dirty');
  assert.ok(!mock.calls.some(([, args]) => args[0] === 'fetch'));
});
test('cancela divergencias y commits locales', () => assert.equal(inspectUpdate(gitMock({ counts: '1\t2\n' }).runner).state, 'diverged'));
test('conserva la versión ante fallo de conexión', () => assert.equal(inspectUpdate(gitMock({ fetch: 1 }).runner).state, 'offline'));
test('bloquea datos personalizados y permite código de LA PURGA aprobado en origin', () => {
  for (const file of ['purga/data/purga.sqlite', 'datos/purga.sqlite', 'config/purga.json', 'config/purga/opciones.json']) assert.equal(isProtected(file), true, file);
  assert.equal(isProtected('plugins/purga.js'), false);
  assert.equal(inspectUpdate(gitMock({ files: 'datos/purga.sqlite\0plugins/menu.js\0' }).runner).state, 'protected');
  assert.equal(inspectUpdate(gitMock({ files: 'plugins/purga.js\0purga/service.js\0' }).runner).state, 'available');
});
test('protege nuevos módulos, configuración, notificaciones y sesión contra actualizaciones', () => {
  for (const file of [
    'plugins/downloads.js', 'plugins/ai.js', 'plugins/hd.js', 'plugins/groups.js',
    'core/accessControl.js', 'services/aiProvider.js', 'notifications/service.js',
    'config/integration.json', 'config/soundStickers.json', 'config/update.json',
    '.env', 'baileys_auth_info/creds.json', 'data/ai-memory.json',
    'backups/SHADOW-20261215.zip', 'control-center/server.js',
  ]) assert.equal(isProtected(file), true, file);
});
test('no ejecuta merge cuando la inspección bloquea la actualización', () => {
  const mock = gitMock({ dirty: '?? AGENTS.md\0' }); const result = applyUpdate(inspectUpdate(mock.runner), mock.runner);
  assert.equal(result.updated, false); assert.ok(!mock.calls.some(([, args]) => args[0] === 'merge'));
});
test('un fallo de merge no ordena operaciones destructivas', () => {
  const mock = gitMock({ merge: 1 }); const result = applyUpdate(inspectUpdate(mock.runner), mock.runner);
  assert.equal(result.state, 'failed'); assert.equal(result.updated, false);
  assert.doesNotMatch(mock.calls.map(([, args]) => args.join(' ')).join('\n'), /reset|clean|checkout|pull/);
});
test('los arrancadores no contienen actualización HTTP ni reset destructivo', () => {
  const root = path.join(__dirname, '..');
  const sources = ['start.sh', 'SHADOW-INICIAR.bat', 'utils/gitRepair.js', 'utils/updater.js']
    .map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  assert.doesNotMatch(sources, /git\s+pull|reset\s+--hard|git\s+clean|raw\.githubusercontent|api\.github\.com/i);
  assert.match(fs.readFileSync(path.join(root, 'start.sh'), 'utf8'), /^#!\/usr\/bin\/env bash/);
});
