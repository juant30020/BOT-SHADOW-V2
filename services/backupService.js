'use strict';

// Respaldos verificables del estado (nunca del código): sesión, configuración y bases.
// Cada respaldo es una carpeta con manifest.json y la huella SHA-256 de cada archivo.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { STATE_DIR, BACKUPS_DIR } = require('../config/paths');

const PREFIX = 'shadow-';
const NAME = /^shadow-\d{8}-\d{6}(?:-[a-z]+)?$/;
const ITEMS = [
  '.env', 'baileys_auth_info', 'data', 'purga/data', 'soul.md', 'memory.md',
  'config/integration.json', 'config/owners.json', 'config/soundStickers.json', 'config/settings.json', 'config/update.json',
];
const SKIP = /(?:\.tmp|\.corrupt-\d+|\.shadow-stop-requested)$/;

const stamp = (date = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
};

async function walk(root, relative) {
  const full = path.join(root, relative);
  const stat = await fs.promises.stat(full).catch(() => null);
  if (!stat) return [];
  if (stat.isFile()) return SKIP.test(relative) ? [] : [relative];
  const nested = await Promise.all((await fs.promises.readdir(full)).map(name => walk(root, `${relative}/${name}`)));
  return nested.flat();
}

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

function createBackupService({ stateDir = STATE_DIR, backupsDir = BACKUPS_DIR, flush = () => {} } = {}) {
  let running = null;

  const folder = name => {
    if (!NAME.test(String(name))) throw new Error('Respaldo no válido.');
    return path.join(backupsDir, name);
  };

  async function make(reason) {
    await flush();
    const name = `${PREFIX}${stamp()}${reason === 'manual' ? '' : `-${reason}`}`;
    const partial = path.join(backupsDir, `.${name}.partial`);
    const files = [];
    try {
      for (const item of ITEMS) {
        for (const file of await walk(stateDir, item)) {
          let data;
          try { data = await fs.promises.readFile(path.join(stateDir, file)); } catch (error) {
            // La sesión de WhatsApp rota claves: un archivo puede desaparecer mientras se copia.
            if (error.code === 'ENOENT') continue;
            throw error;
          }
          const target = path.join(partial, file);
          await fs.promises.mkdir(path.dirname(target), { recursive: true });
          await fs.promises.writeFile(target, data, { mode: 0o600 });
          files.push({ file, bytes: data.length, sha256: sha256(data) });
        }
      }
      if (!files.length) throw new Error('No hay datos que respaldar todavía.');
      const manifest = { version: 2, createdAt: new Date().toISOString(), reason, files };
      await fs.promises.writeFile(path.join(partial, 'manifest.json'), JSON.stringify(manifest, null, 1), { mode: 0o600 });
      await fs.promises.rename(partial, path.join(backupsDir, name));
    } catch (error) {
      await fs.promises.rm(partial, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    const check = await verify(name);
    if (!check.ok) throw new Error('El respaldo no superó la verificación.');
    return { name, files: files.length, bytes: files.reduce((sum, item) => sum + item.bytes, 0) };
  }

  function create({ reason = 'manual' } = {}) {
    if (!running) running = make(reason).finally(() => { running = null; });
    return running;
  }

  async function readManifest(name) {
    const manifest = JSON.parse(await fs.promises.readFile(path.join(folder(name), 'manifest.json'), 'utf8'));
    if (!Array.isArray(manifest?.files)) throw new Error('El respaldo no tiene un manifiesto válido.');
    for (const { file } of manifest.files) {
      if (path.isAbsolute(file) || file.split(/[\\/]/).includes('..') || !ITEMS.some(item => file === item || file.startsWith(`${item}/`))) {
        throw new Error('El manifiesto contiene una ruta no permitida.');
      }
    }
    return manifest;
  }

  async function list() {
    const names = (await fs.promises.readdir(backupsDir).catch(() => [])).filter(name => NAME.test(name)).sort().reverse();
    return Promise.all(names.map(async name => {
      try {
        const manifest = await readManifest(name);
        return { name, createdAt: Date.parse(manifest.createdAt), reason: manifest.reason, files: manifest.files.length, bytes: manifest.files.reduce((sum, item) => sum + item.bytes, 0), valid: true };
      } catch { return { name, createdAt: null, files: 0, bytes: 0, valid: false }; }
    }));
  }

  async function verify(name) {
    const manifest = await readManifest(name);
    const bad = [];
    for (const { file, sha256: expected } of manifest.files) {
      const data = await fs.promises.readFile(path.join(folder(name), file)).catch(() => null);
      if (!data || sha256(data) !== expected) bad.push(file);
    }
    return { ok: !bad.length, files: manifest.files.length, bad };
  }

  async function remove(name) {
    await fs.promises.rm(folder(name), { recursive: true, force: true });
  }

  /** Conserva los automáticos más recientes; los manuales solo los borra el propietario. */
  async function prune(keep) {
    const old = (await list()).filter(item => item.reason === 'auto').slice(Math.max(1, keep));
    for (const item of old) await remove(item.name);
    return old.length;
  }

  /** Con SHADOW detenido. Aparta los datos actuales en otro respaldo antes de tocar nada. */
  async function restore(name) {
    const check = await verify(name);
    if (!check.ok) throw new Error(`El respaldo está dañado (${check.bad.length} archivos). No se cambió nada.`);
    const manifest = await readManifest(name);
    const safety = await make('previo');
    const wanted = new Set(manifest.files.map(item => item.file));
    // La sesión se reemplaza entera: mezclar claves de dos momentos la invalida.
    if ([...wanted].some(file => file.startsWith('baileys_auth_info/'))) {
      await fs.promises.rm(path.join(stateDir, 'baileys_auth_info'), { recursive: true, force: true });
    }
    for (const file of wanted) {
      const target = path.join(stateDir, file);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.copyFile(path.join(folder(name), file), target);
    }
    return { restored: wanted.size, safety: safety.name };
  }

  return { create, list, verify, remove, prune, restore };
}

module.exports = { createBackupService, ITEMS };
