'use strict';

const fs = require('fs');
const path = require('path');

class InstanceLockError extends Error {
  constructor(message) { super(message); this.name = 'InstanceLockError'; }
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) {
    return error?.code === 'EPERM';
  }
}

function acquire(root = path.resolve(__dirname, '..')) {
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
    if (isAlive(existing.pid)) {
      throw new InstanceLockError(`SHADOW ya se ejecuta con PID ${existing.pid}.`);
    }
    throw new InstanceLockError(`Se encontró un bloqueo obsoleto de PID ${existing.pid}; no se eliminó automáticamente. Comprueba que SHADOW no esté ejecutándose y elimina ${file} para continuar.`);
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

module.exports = { acquire, isAlive, InstanceLockError };
