'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { isAlive, isNodeProcess } = require('../utils/instanceLock');

const ROOT = path.resolve(__dirname, '..');
const INSTANCE_LOCK = path.join(ROOT, '.shadow-instance.lock');
const SUPERVISOR_LOCK = path.join(ROOT, '.shadow-supervisor.lock');
const STOP_SENTINEL = path.join(ROOT, 'data', '.shadow-stop-requested');
const LOG_FILE = path.join(ROOT, 'logs', 'supervisor.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024;
// Códigos de salida acordados con index.js y utils/crashGuard.js.
const EXIT_STOP = 42;
const EXIT_RESTART = 43;
const EXIT_STORAGE_LOST = 44;

function writeLog(message, logFile = LOG_FILE) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG_BYTES) {
      const rotated = `${logFile}.1`;
      try { fs.unlinkSync(rotated); } catch {}
      try { fs.renameSync(logFile, rotated); } catch {}
    }
    fs.appendFileSync(logFile, line, 'utf8');
  } catch {}
  return line;
}

function readLock(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && Number.isInteger(raw.pid) && raw.pid > 0) return raw;
  } catch {}
  return null;
}

function cleanStaleLock(file, logFile = LOG_FILE) {
  if (!fs.existsSync(file)) return { existed: false, alive: false, cleaned: false };
  const data = readLock(file);
  if (data && isNodeProcess(data.pid)) {
    return { existed: true, alive: true, pid: data.pid, cleaned: false };
  }
  try {
    fs.unlinkSync(file);
    writeLog(`Bloqueo obsoleto eliminado de forma segura: ${path.basename(file)} (PID previo: ${data?.pid || 'desconocido'}).`, logFile);
    return { existed: true, alive: false, pid: data?.pid || null, cleaned: true };
  } catch (error) {
    writeLog(`No se pudo limpiar bloqueo obsoleto ${path.basename(file)}: ${error.message}`, logFile);
    return { existed: true, alive: false, pid: data?.pid || null, cleaned: false, error: error.message };
  }
}

function assertNoActiveInstance(root = ROOT, logFile = LOG_FILE) {
  const inst = cleanStaleLock(path.join(root, '.shadow-instance.lock'), logFile);
  if (inst.alive) {
    throw new Error(`SHADOW ya está ejecutándose (PID ${inst.pid}). Detén esa instancia antes de iniciar otra.`);
  }
  const sup = cleanStaleLock(path.join(root, '.shadow-supervisor.lock'), logFile);
  if (sup.alive && sup.pid !== process.pid) {
    throw new Error(`El supervisor de SHADOW ya está activo (PID ${sup.pid}).`);
  }
}

function acquireSupervisorLock(file = SUPERVISOR_LOCK) {
  try {
    // 'wx' evita que dos supervisores lanzados a la vez crean ambos tener el bloqueo.
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, 2), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Otro supervisor de SHADOW acaba de iniciarse.');
    throw error;
  }
  return () => {
    try {
      const current = readLock(file);
      if (current?.pid === process.pid) fs.unlinkSync(file);
    } catch {}
  };
}

async function resolvePanelPort(root = ROOT) {
  // Si el panel está en marcha, él mismo anotó el puerto que consiguió abrir.
  try {
    const live = JSON.parse(fs.readFileSync(path.join(root, 'data', 'panel.json'), 'utf8'));
    if (isAlive(live.pid) && Number.isInteger(live.port)) return live.port;
  } catch {}
  if (process.env.SHADOW_PANEL_PORT) {
    const p = Number(process.env.SHADOW_PANEL_PORT);
    if (Number.isInteger(p) && p >= 1024 && p <= 65535) return p;
  }
  const dbFile = path.join(root, 'data', 'control-center.sqlite');
  if (fs.existsSync(dbFile)) {
    let db;
    try {
      const SQL = await require('sql.js/dist/sql-wasm-inline.js')();
      db = new SQL.Database(fs.readFileSync(dbFile));
      const stmt = db.prepare("SELECT value_json FROM cc_settings WHERE key='port'");
      if (stmt.step()) {
        const row = stmt.getAsObject();
        stmt.free();
        const parsed = Number(JSON.parse(row.value_json));
        if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) return parsed;
      } else {
        stmt.free();
      }
    } catch {
      // Ignorar errores de lectura y usar el puerto predeterminado 3737.
    } finally {
      try { db?.close?.(); } catch {}
    }
  }
  return 3737;
}

async function checkHealth(port) {
  const targetPort = port || await resolvePanelPort();
  try {
    const res = await fetch(`http://127.0.0.1:${targetPort}/api/health`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json();
    return { ok: Boolean(data?.ok), status: res.status, data };
  } catch {
    return { ok: false, status: null };
  }
}

async function runSupervised({
  root = ROOT,
  entry = path.join(ROOT, 'index.js'),
  logFile = LOG_FILE,
  stopSentinel = path.join(root, 'data', '.shadow-stop-requested'),
  supervisorLock = path.join(root, '.shadow-supervisor.lock'),
  spawnImpl = spawn,
  stdio = 'inherit',
  backoffSchedule = [3000, 6000, 12000, 30000, 60000, 120000, 300000],
  healthyMs = 60000,
  maxFastFailures = 20,
  restartDelayMs = 1000,
  storagePollMs = 10000,
  storageWaitMs = 60 * 60 * 1000,
} = {}) {
  assertNoActiveInstance(root, logFile);
  try { fs.unlinkSync(stopSentinel); } catch {}
  const releaseLock = acquireSupervisorLock(supervisorLock);
  writeLog(`Supervisor iniciado (PID ${process.pid}).`, logFile);

  let stopRequested = false;
  let currentChild = null;
  let attempt = 0;
  let fastFailures = 0;

  const onSignal = sig => {
    stopRequested = true;
    writeLog(`Señal ${sig} recibida por supervisor.`, logFile);
    try { currentChild?.kill?.('SIGINT'); } catch {}
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    while (!stopRequested && !fs.existsSync(stopSentinel)) {
      if (!fs.existsSync(entry)) { await new Promise(resolve => setTimeout(resolve, 1000)); if (!fs.existsSync(entry)) break; }
      cleanStaleLock(path.join(root, '.shadow-instance.lock'), logFile);
      const startedAt = Date.now();
      writeLog(`Iniciando proceso principal (${path.basename(entry)}).`, logFile);

      const exitCode = await new Promise(resolve => {
        const child = spawnImpl(process.execPath, [entry], {
          cwd: root,
          env: process.env,
          stdio,
          windowsHide: true,
        });
        currentChild = child;
        child.on('exit', (code, signal) => {
          currentChild = null;
          writeLog(`Proceso principal finalizó (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`, logFile);
          resolve(code);
        });
        child.on('error', err => {
          currentChild = null;
          writeLog(`Error lanzando proceso principal: ${err.message}`, logFile);
          resolve(1);
        });
      });

      if (stopRequested || fs.existsSync(stopSentinel) || exitCode === EXIT_STOP) {
        writeLog(`Supervisor finalizado de forma controlada (exitCode=${exitCode}).`, logFile);
        break;
      }

      if (exitCode === EXIT_RESTART) {
        attempt = 0;
        fastFailures = 0;
        writeLog('Reinicio solicitado por el bot o el panel.', logFile);
        await new Promise(resolve => setTimeout(resolve, restartDelayMs));
        continue;
      }

      if (exitCode === EXIT_STORAGE_LOST || !fs.existsSync(entry)) {
        writeLog('El disco de SHADOW no está disponible. Esperando a que vuelva.', logFile);
        const deadline = Date.now() + storageWaitMs;
        while (!stopRequested && !fs.existsSync(entry) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, storagePollMs));
        }
        if (!fs.existsSync(entry)) {
          writeLog('El disco no volvió a tiempo. Supervisor finalizado.', logFile);
          break;
        }
        attempt = 0;
      }

      const healthy = Date.now() - startedAt >= healthyMs;
      if (healthy) { attempt = 0; fastFailures = 0; } else fastFailures++;
      if (fastFailures >= maxFastFailures) {
        writeLog(`SHADOW falló ${fastFailures} veces seguidas al arrancar. Se detiene para no reiniciar sin fin; revisa logs/error.log.`, logFile);
        break;
      }
      const delay = backoffSchedule[Math.min(attempt, backoffSchedule.length - 1)];
      attempt++;
      writeLog(`Reinicio automático programado en ${Math.round(delay / 1000)} s (intento ${attempt}).`, logFile);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    try { fs.unlinkSync(stopSentinel); } catch {}
    releaseLock();
  }
}

function startBackground(root = ROOT) {
  assertNoActiveInstance(root);
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  const outFd = fs.openSync(LOG_FILE, 'a');
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'shadow-supervisor.js'), 'start'], {
    cwd: root,
    detached: true,
    stdio: ['ignore', outFd, outFd],
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  writeLog(`Supervisor en segundo plano lanzado (PID ${child.pid}).`);
  return child.pid;
}

async function stopControlled(root = ROOT, timeoutMs = 20000) {
  const sentinel = path.join(root, 'data', '.shadow-stop-requested');
  fs.mkdirSync(path.dirname(sentinel), { recursive: true });
  fs.writeFileSync(sentinel, new Date().toISOString(), { mode: 0o600 });

  const inst = readLock(path.join(root, '.shadow-instance.lock'));
  const sup = readLock(path.join(root, '.shadow-supervisor.lock'));

  // En Windows una señal mata el proceso sin dejarle guardar: el bot vigila el archivo de
  // parada y cierra por sí mismo. Las señales quedan para sistemas que sí las entregan.
  if (process.platform !== 'win32') {
    for (const lock of [inst, sup]) {
      if (lock?.pid && isAlive(lock.pid)) {
        try { process.kill(lock.pid, 'SIGINT'); } catch {}
      }
    }
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const instAlive = inst?.pid && isAlive(inst.pid);
    const supAlive = sup?.pid && isAlive(sup.pid);
    if (!instAlive && !supAlive) break;
    await new Promise(r => setTimeout(r, 250));
  }

  for (const lock of [inst, sup]) {
    // isNodeProcess evita terminar un programa ajeno que haya heredado ese PID.
    if (lock?.pid && isNodeProcess(lock.pid)) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(lock.pid), '/T', '/F'], { windowsHide: true });
      } else {
        try { process.kill(lock.pid, 'SIGKILL'); } catch {}
      }
    }
  }

  cleanStaleLock(path.join(root, '.shadow-instance.lock'));
  cleanStaleLock(path.join(root, '.shadow-supervisor.lock'));
  try { fs.unlinkSync(sentinel); } catch {}
  writeLog('Detención controlada completada.');
  return true;
}

function safeRepair(root = ROOT) {
  const report = [];
  const inst = cleanStaleLock(path.join(root, '.shadow-instance.lock'));
  report.push(inst.alive
    ? `[AVISO] Hay una instancia activa de SHADOW (PID ${inst.pid}); no se tocó su bloqueo.`
    : inst.cleaned
      ? `[OK] Bloqueo obsoleto .shadow-instance.lock limpiado (PID muerto ${inst.pid}).`
      : '[OK] Sin bloqueo de instancia obsoleto.');

  const sup = cleanStaleLock(path.join(root, '.shadow-supervisor.lock'));
  report.push(sup.alive
    ? `[AVISO] Hay un supervisor activo (PID ${sup.pid}).`
    : sup.cleaned
      ? `[OK] Bloqueo obsoleto .shadow-supervisor.lock limpiado.`
      : '[OK] Sin bloqueo de supervisor obsoleto.');

  for (const dir of ['logs', 'temp', 'data', 'config']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  report.push('[OK] Directorios de trabajo verificados (logs, temp, data, config).');

  const integrationFile = path.join(root, 'config', 'integration.json');
  if (fs.existsSync(integrationFile)) {
    try {
      JSON.parse(fs.readFileSync(integrationFile, 'utf8'));
      report.push('[OK] config/integration.json es JSON válido.');
    } catch {
      report.push('[ALERTA] config/integration.json tiene formato inválido; integrationStore lo respaldará al iniciar.');
    }
  }
  report.push('[OK] Sesión baileys_auth_info, .env y base de LA PURGA conservados intactos.');
  return report;
}

async function main() {
  const cmd = String(process.argv[2] || 'status').toLowerCase();
  if (cmd === 'start') {
    await runSupervised();
    return 0;
  }
  if (cmd === 'start-bg') {
    const pid = startBackground();
    console.log(`[OK] SHADOW iniciado en segundo plano (supervisor PID ${pid}).`);
    return 0;
  }
  if (cmd === 'stop') {
    await stopControlled();
    console.log('[OK] SHADOW detenido de forma segura.');
    return 0;
  }
  if (cmd === 'restart') {
    await stopControlled();
    const pid = startBackground();
    console.log(`[OK] SHADOW reiniciado en segundo plano (supervisor PID ${pid}).`);
    return 0;
  }
  if (cmd === 'status') {
    const inst = readLock(INSTANCE_LOCK);
    const sup = readLock(SUPERVISOR_LOCK);
    const port = await resolvePanelPort();
    const health = await checkHealth(port);
    console.log(`[SHADOW · Supervisor]`);
    console.log(`Instancia bot: ${inst?.pid && isAlive(inst.pid) ? `activa (PID ${inst.pid})` : 'detenida'}`);
    console.log(`Supervisor: ${sup?.pid && isAlive(sup.pid) ? `activo (PID ${sup.pid})` : 'detenido'}`);
    console.log(`Panel Control Center (127.0.0.1:${port}): ${health.ok ? 'en línea' : 'no responde'}`);
    return 0;
  }
  if (cmd === 'port') {
    console.log(await resolvePanelPort());
    return 0;
  }
  if (cmd === 'repair') {
    for (const line of safeRepair()) console.log(line);
    return 0;
  }
  console.log('Uso: node scripts/shadow-supervisor.js <start|start-bg|stop|restart|status|repair>');
  return 1;
}

if (require.main === module) {
  main().then(code => { process.exitCode = code; }).catch(err => {
    console.error(`[ERROR] ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  assertNoActiveInstance,
  checkHealth,
  cleanStaleLock,
  readLock,
  resolvePanelPort,
  EXIT_STOP,
  EXIT_RESTART,
  EXIT_STORAGE_LOST,
  runSupervised,
  safeRepair,
  startBackground,
  stopControlled,
  writeLog,
};
