'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { STATE_DIR } = require('../config/paths');

class InstanceLockError extends Error {
  constructor(message) { super(message); this.name = 'InstanceLockError'; }
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * Tras un apagón, Windows puede reutilizar el PID anotado para otro programa. El bloqueo solo
 * vale si ese PID sigue vivo y además es un proceso de Node.
 */
function isNodeProcess(pid) {
  if (!isAlive(pid)) return false;
  if (pid === process.pid) return true;
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      if (result.error || result.status !== 0 || !result.stdout) return true;
      return /"node(?:\.exe)?"/i.test(result.stdout);
    }
    return /node/i.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'));
  } catch {
    return true; // Ante la duda se respeta el bloqueo.
  }
}

function acquire(root = STATE_DIR, { retried = false } = {}) {
  const file = path.join(root, '.shadow-instance.lock');
  try {
    fs.writeFileSync(file, JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }, null, 2), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw new InstanceLockError(`No se pudo crear el bloqueo de instancia: ${error.message}`);
    }

    let existing;
    try {
      existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new InstanceLockError(`El bloqueo ${file} no se puede leer o está dañado; no se sobrescribió. Comprueba que SHADOW no esté ejecutándose y revisa el archivo manualmente.`);
    }
    if (!Number.isInteger(existing?.pid) || existing.pid < 1) {
      throw new InstanceLockError(`El bloqueo ${file} no contiene un PID válido; no se sobrescribió. Comprueba que SHADOW no esté ejecutándose y revisa el archivo manualmente.`);
    }
    if (isNodeProcess(existing.pid)) {
      throw new InstanceLockError(`SHADOW ya se ejecuta con PID ${existing.pid}.`);
    }
    if (retried) throw new InstanceLockError(`No se pudo retirar el bloqueo obsoleto ${file}.`);
    // El dueño anotado ya no existe: quedó de un corte de luz o un cierre forzado.
    try { fs.unlinkSync(file); } catch (unlinkError) {
      if (unlinkError.code !== 'ENOENT') throw new InstanceLockError(`No se pudo retirar el bloqueo obsoleto ${file}: ${unlinkError.message}`);
    }
    return acquire(root, { retried: true });
  }

  let released = false;
  return {
    file,
    release() {
      if (released) return;
      released = true;
      try {
        const current = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (current?.pid === process.pid) fs.unlinkSync(file);
      } catch {}
    },
  };
}

module.exports = { acquire, isAlive, isNodeProcess, InstanceLockError };
