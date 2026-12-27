'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
process.chdir(root);
require('../config/env').loadEnv();

const required = [];
const optional = [];

function report(list, ok, label, detail = '') {
  list.push({ ok, label, detail });
}

function commandVersion(command, args) {
  const windowsNpm = process.platform === 'win32' && command === 'npm';
  const executable = windowsNpm ? (process.env.ComSpec || 'cmd.exe') : command;
  const executableArgs = windowsNpm ? ['/d', '/s', '/c', 'npm --version'] : args;
  const result = spawnSync(executable, executableArgs, {
    cwd: root,
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) return null;
  return `${result.stdout || ''}${result.stderr || ''}`.trim().split(/\r?\n/)[0] || 'disponible';
}

function executableVersion(command, args, label, list) {
  const version = commandVersion(command, args);
  report(list, !!version, label, version || 'No encontrado o no ejecutable.');
}

function loadLockfile(rootDir = root) {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8'));
    return lock && typeof lock === 'object' ? lock : null;
  } catch {
    return null;
  }
}

function checkInstalledDependencies(packageJson, { rootDir = root, lockfile = loadLockfile(rootDir) } = {}) {
  const dependencies = packageJson?.dependencies || {};
  const lockPackages = lockfile?.packages || {};
  return Object.entries(dependencies).map(([dependency, requested]) => {
    const packageFile = path.join(rootDir, 'node_modules', dependency, 'package.json');
    try {
      const installed = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
      const lockEntry = lockPackages[`node_modules/${dependency}`];
      const lockedVersion = lockEntry?.version;
      if (installed.name !== dependency) {
        return { dependency, requested, ok: false, detail: 'package.json no corresponde al nombre esperado.' };
      }
      if (!installed.version || (lockedVersion && installed.version !== lockedVersion)) {
        return { dependency, requested, ok: false, detail: `Versión instalada ${installed.version || 'desconocida'}; package-lock espera ${lockedVersion || 'una versión válida'}.` };
      }
      return { dependency, requested, ok: true, version: installed.version };
    } catch (error) {
      return { dependency, requested, ok: false, detail: error.code === 'ENOENT' ? 'No está instalado en node_modules del proyecto.' : 'package.json inválido.' };
    }
  });
}

async function main() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  report(required, nodeMajor >= 20, `Node.js ${process.versions.node}`, nodeMajor >= 20 ? 'Requisito: versión 20 o posterior.' : 'Instala Node.js 20 o posterior.');
  executableVersion('npm', ['--version'], 'npm', required);
  const { resolveFfmpegPath, resolveFfprobePath } = require('../utils/ffmpegBin');
  executableVersion(resolveFfmpegPath(), ['-version'], 'FFmpeg', required);
  executableVersion(resolveFfprobePath(), ['-version'], 'FFprobe', required);
  executableVersion('git', ['--version'], 'Git (actualizador automático)', optional);

  const packageJson = require(path.join(root, 'package.json'));
  for (const item of checkInstalledDependencies(packageJson)) {
    report(required, item.ok, `Dependencia npm: ${item.dependency}${item.version ? `@${item.version}` : ''}`, item.ok ? '' : item.detail);
  }

  try {
    const initSqlJs = require('sql.js/dist/sql-wasm-inline.js');
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.close();
    report(required, true, 'SQLite WASM (sql.js)', 'Se pudo inicializar una base temporal en memoria.');
  } catch (error) {
    report(required, false, 'SQLite WASM (sql.js)', error.message);
  }

  try {
    const probe = path.join(os.tmpdir(), `botshadow-install-check-${process.pid}.tmp`);
    fs.writeFileSync(probe, 'ok', { flag: 'wx' });
    fs.unlinkSync(probe);
    report(required, true, 'Escritura y limpieza de temporales', os.tmpdir());
  } catch (error) {
    report(required, false, 'Escritura y limpieza de temporales', error.message);
  }

  const envFile = path.join(root, '.env');
  report(optional, fs.existsSync(envFile), 'Configuración .env', fs.existsSync(envFile)
    ? 'Existe; comprueba manualmente las API keys que quieras usar.'
    : 'No existe. Copia .env.example a .env para configurar proveedores externos.');

  const { resolveYtDlpPath, resolveInstaloaderPath } = require('../utils/externalTools');
  executableVersion(resolveYtDlpPath(), ['--version'], 'yt-dlp (stickers, búsqueda de audio/video)', optional);
  executableVersion(resolveInstaloaderPath(), ['--version'], 'instaloader (enlaces de Instagram para stickers)', optional);

  console.log(`\nEscaneo de instalación BOT-SHADOW (${process.platform}, ${process.arch})`);
  for (const item of required) {
    console.log(`${item.ok ? '[OK]' : '[FALTA]'} ${item.label}${item.detail ? ` — ${item.detail}` : ''}`);
  }
  for (const item of optional) {
    console.log(`${item.ok ? '[OK]' : '[OPCIONAL]'} ${item.label}${item.detail ? ` — ${item.detail}` : ''}`);
  }

  const missing = required.filter(item => !item.ok);
  if (missing.length) {
    console.log(`\nFaltan ${missing.length} requisito(s). Corrige los indicados y vuelve a ejecutar la opcion 8 de SHADOW-MENU.bat.`);
    process.exitCode = 1;
  } else {
    console.log('\nTODO LISTO PARA CORRER BOT. Este escaneo no inició WhatsApp.');
    if (optional.some(item => !item.ok)) {
      console.log('Las funciones marcadas como opcionales necesitan sus herramientas y/o credenciales externas.');
    }
  }
}

if (require.main === module) {
  main().catch(error => {
  console.error(`Falló el escaneo de instalación: ${error.message}`);
  process.exitCode = 1;
  });
}

module.exports = { checkInstalledDependencies, loadLockfile };
