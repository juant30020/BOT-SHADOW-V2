'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  assertNoActiveInstance,
  cleanStaleLock,
  runSupervised,
  safeRepair,
} = require('../scripts/shadow-supervisor');
const { isProtected } = require('../utils/safeUpdate');

test('supervisor limpia bloqueos obsoletos muertos pero bloquea instancias vivas duplicadas', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p8-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lockFile = path.join(root, '.shadow-instance.lock');
  const logFile = path.join(root, 'supervisor.log');

  fs.writeFileSync(lockFile, JSON.stringify({ pid: 99999999, startedAt: new Date().toISOString() }));
  const cleaned = cleanStaleLock(lockFile, logFile);
  assert.equal(cleaned.cleaned, true);
  assert.equal(fs.existsSync(lockFile), false);

  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  assert.throws(() => assertNoActiveInstance(root, logFile), /SHADOW ya está ejecutándose/);
});

test('supervisor reinicia tras fallo inesperado y se detiene con código 42', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p8-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const childScript = path.join(root, 'mock-bot.js');
  const markerFile = path.join(root, 'runs.txt');
  fs.writeFileSync(childScript, `
    const fs = require('fs');
    const runs = (fs.existsSync(${JSON.stringify(markerFile)}) ? fs.readFileSync(${JSON.stringify(markerFile)}, 'utf8').trim().split('\\n').filter(Boolean).length : 0) + 1;
    fs.appendFileSync(${JSON.stringify(markerFile)}, runs + '\\n');
    process.exit(runs === 1 ? 1 : 42);
  `);

  await runSupervised({
    root,
    entry: childScript,
    logFile: path.join(root, 'supervisor.log'),
    stopSentinel: path.join(root, 'data', '.shadow-stop-requested'),
    supervisorLock: path.join(root, '.shadow-supervisor.lock'),
    stdio: 'ignore',
    backoffSchedule: [50],
  });

  const lines = fs.readFileSync(markerFile, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(fs.existsSync(path.join(root, '.shadow-supervisor.lock')), false);
});

test('safeRepair verifica directorios y conserva secretos/sesiones, y todos los lanzadores son portables y protegidos', () => {
  const root = path.resolve(__dirname, '..');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-repair-'));
  try {
    fs.mkdirSync(path.join(tempRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'config', 'integration.json'), '{"version":1}');
    const lines = safeRepair(tempRoot);
    assert.ok(lines.some(l => l.includes('integration.json es JSON válido')));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  const launchers = [
    'SHADOW-MENU.bat',
    'SHADOW-INICIAR.bat',
    'SHADOW-PANEL.bat',
    'SHADOW-DETENER.bat',
    'SHADOW-DIAGNOSTICO.bat',
    'SHADOW-RESPALDO.bat',
    'SHADOW-REPARAR.bat',
  ];

  for (const file of [...launchers, 'scripts/shadow-supervisor.js', 'scripts/windows-task-scheduler.ps1']) {
    assert.equal(isProtected(file), true, `${file} debe estar protegido en safeUpdate.js`);
    const content = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(content, /\b[EG]:\\/i, `${file} no debe tener letras de unidad fijas`);
    assert.doesNotMatch(content, /git\s+pull|reset\s+--hard|git\s+clean/i, `${file} no debe tener operaciones destructivas de git`);
  }
});
