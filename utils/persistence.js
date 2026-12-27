'use strict';

// Persistencia compartida por todas las bases locales.
//  - Escritura atómica (temporal + rename): un corte nunca deja un archivo a medias.
//  - Guardado diferido asíncrono: no bloquea el bucle de eventos mientras escribe en la USB.
//  - Si el disco falla, reintenta con espera creciente y avisa una sola vez, sin lanzar
//    excepciones desde un temporizador.
//  - Conserva una copia .bak diaria y recupera desde ella si la base está dañada.
const fs = require('fs');
const path = require('path');

const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = [1000, 2000, 5000, 15_000, 30_000, 60_000];

const stats = { writes: 0, failures: 0, failing: 0, recovered: 0, lastWriteMs: 0, lastError: null, lastErrorAt: null };

function log(level, message) {
  try { require('./logger')[level](message); } catch {}
}

function replaceFile(temp, file) {
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    // En Windows un antivirus puede retener el destino un instante.
    if (!['EPERM', 'EACCES', 'EBUSY', 'EEXIST'].includes(error.code)) throw error;
    fs.copyFileSync(temp, file);
    try { fs.unlinkSync(temp); } catch {}
  }
}

function writeFileAtomicSync(file, data, { mode = 0o600 } = {}) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temp, data, { mode });
    replaceFile(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}

class DeferredSaver {
  constructor({ file, serialize, debounceMs = 1000, maxWaitMs = 5000, label = 'datos' }) {
    this.file = file;
    this.serialize = serialize;
    this.debounceMs = debounceMs;
    this.maxWaitMs = Math.max(maxWaitMs, debounceMs);
    this.label = label;
    this.dirty = false;
    this.version = 0;
    this.firstDirtyAt = 0;
    this.timer = null;
    this.writing = null;
    this.failures = 0;
    this.closed = false;
  }

  schedule() {
    if (this.closed) return;
    const now = Date.now();
    if (!this.dirty) this.firstDirtyAt = now;
    this.dirty = true;
    this.version++;
    if (this.failures) { if (!this.timer) this.arm(this.retryDelay()); return; }
    const remaining = Math.max(0, this.firstDirtyAt + this.maxWaitMs - now);
    this.arm(Math.min(this.debounceMs, remaining));
  }

  retryDelay() {
    return RETRY_MS[Math.min(this.failures - 1, RETRY_MS.length - 1)];
  }

  arm(delay) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushAsync();
    }, delay);
    this.timer.unref?.();
  }

  async flushAsync() {
    if (this.closed || !this.dirty) return true;
    if (this.writing) { await this.writing; return this.flushAsync(); }
    this.writing = this.writeOnce().finally(() => { this.writing = null; });
    return this.writing;
  }

  async writeOnce() {
    const version = this.version;
    const temp = `${this.file}.${process.pid}.async.tmp`;
    const started = Date.now();
    try {
      const data = this.serialize();
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
      await fs.promises.writeFile(temp, data, { mode: 0o600 });
      // Si entretanto hubo un guardado síncrono, el archivo ya es más nuevo que esta copia.
      if (this.closed || this.syncedVersion >= version) {
        await fs.promises.unlink(temp).catch(() => {});
        return true;
      }
      replaceFile(temp, this.file);
      this.succeeded(version, started);
      return true;
    } catch (error) {
      await fs.promises.unlink(temp).catch(() => {});
      this.failed(error);
      return false;
    }
  }

  /** Guardado inmediato y síncrono: configuración, moderación y cierre del proceso. */
  flushSync() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const version = this.version;
    const started = Date.now();
    try {
      writeFileAtomicSync(this.file, this.serialize());
    } catch (error) {
      this.dirty = true;
      this.failed(error);
      throw new Error(`No se pudo guardar ${this.label}: ${error.message}`, { cause: error });
    }
    this.syncedVersion = version;
    this.succeeded(version, started);
  }

  succeeded(version, started) {
    stats.writes++;
    stats.lastWriteMs = Date.now() - started;
    if (this.failures) stats.failing--;
    if (this.failures) log('info', `[persistencia] ${this.label}: el guardado volvió a funcionar.`);
    this.failures = 0;
    if (this.version === version) this.dirty = false;
    else { this.firstDirtyAt = Date.now(); if (!this.timer) this.arm(this.debounceMs); }
  }

  failed(error) {
    stats.failures++;
    stats.lastError = `${this.label}: ${error.message}`;
    stats.lastErrorAt = Date.now();
    this.failures++;
    if (this.failures === 1) {
      stats.failing++;
      log('error', `[persistencia] No se pudo guardar ${this.label}: ${error.message}. Se conserva en memoria y se reintentará.`);
    }
    if (!this.closed && !this.timer) this.arm(this.retryDelay());
  }

  close({ flush = true } = {}) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    try { if (flush && this.dirty) this.flushSync(); } finally {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
      this.closed = true;
    }
  }
}

function openChecked(SQL, buffer) {
  const db = new SQL.Database(buffer);
  try {
    const result = db.exec('PRAGMA quick_check')[0]?.values?.[0]?.[0];
    if (result !== 'ok') throw new Error(String(result || 'comprobación sin resultado'));
    return db;
  } catch (error) {
    try { db.close(); } catch {}
    throw error;
  }
}

function refreshBackup(file) {
  const backup = `${file}.bak`;
  try {
    const previous = fs.statSync(backup, { throwIfNoEntry: false });
    if (previous && Date.now() - previous.mtimeMs < BACKUP_INTERVAL_MS) return;
    const temp = `${backup}.${process.pid}.tmp`;
    fs.copyFileSync(file, temp);
    replaceFile(temp, backup);
    const now = new Date();
    fs.utimesSync(backup, now, now);
  } catch (error) {
    log('warn', `[persistencia] No se pudo renovar la copia de ${path.basename(file)}: ${error.message}`);
  }
}

/**
 * Abre una base SQLite en memoria desde disco. Una base dañada nunca se sobrescribe: se aparta
 * como .corrupt-<fecha> y se recupera la copia .bak si está sana.
 */
function openDatabaseFile(SQL, file, { label = path.basename(file) } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) return new SQL.Database();
  try {
    const db = openChecked(SQL, fs.readFileSync(file));
    refreshBackup(file);
    return db;
  } catch (error) {
    if (['EIO', 'EACCES', 'EPERM', 'EBUSY', 'ENODEV'].includes(error.code)) throw error;
    const quarantine = `${file}.corrupt-${Date.now()}`;
    fs.copyFileSync(file, quarantine);
    log('error', `[persistencia] ${label} está dañada (${error.message}). Se apartó en ${path.basename(quarantine)}.`);
    try {
      const db = openChecked(SQL, fs.readFileSync(`${file}.bak`));
      stats.recovered++;
      log('warn', `[persistencia] ${label} se recuperó desde su copia .bak.`);
      return db;
    } catch {
      log('error', `[persistencia] ${label} no tiene una copia sana; se inicia vacía y el archivo dañado queda conservado.`);
      return new SQL.Database();
    }
  }
}

module.exports = { DeferredSaver, openDatabaseFile, writeFileAtomicSync, persistenceStats: () => ({ ...stats }) };
