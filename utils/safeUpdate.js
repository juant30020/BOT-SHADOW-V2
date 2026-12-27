'use strict';

// Actualización limitada al remoto origin de BOT-SHADOW.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// El código de LA PURGA viaja versionado por origin; los datos locales no.
const PROTECTED_PATHS = [
  'purga/data/', 'datos/', 'data/', 'temp/', 'baileys_auth_info/', 'backups/',
  'config/purga.json', 'config/purga/', 'config/integration.json',
  'config/settings.json', 'config/owners.json', 'config/soundStickers.json',
  'config/update.json',
  'core/', 'services/', 'notifications/', 'control-center/', 'plugins/modules.js', 'plugins/ai.js',
  'plugins/downloads.js', 'plugins/hd.js', 'plugins/groups.js',
  'plugins/adminControl.js', 'plugins/shadow.js', 'plugins/social.js', 'plugins/menu.js', 'plugins/owner.js',
  'index.js', 'start.sh', 'soul.md', 'memory.md', 'config/paths.js', 'config/env.js', 'config/owner.js', 'config/integration.js',
  'utils/', 'scripts/shadow-cli.js', 'scripts/restore-shadow.ps1',
  'scripts/shadow-supervisor.js', 'scripts/windows-task-scheduler.ps1', 'scripts/benchmark-optimizations.js',
  'SHADOW-MENU.bat', 'SHADOW-INICIAR.bat', 'SHADOW-PANEL.bat', 'SHADOW-DETENER.bat',
  '.env',
];
const PROTECTED_DATABASE = /(?:^|\/)[^/]+\.(?:db|sqlite|sqlite3)$/i;

function runGit(args, runner = spawnSync) {
  const result = runner('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return { ok: result.status === 0 && !result.error, status: result.status, stdout: result.stdout || '', stderr: result.stderr || result.error?.message || '' };
}

function isProtected(file) {
  const normalized = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return PROTECTED_PATHS.some((item) => normalized === item || normalized.startsWith(item))
    || PROTECTED_DATABASE.test(normalized);
}

function currentBranch(runner) {
  const branch = runGit(['branch', '--show-current'], runner);
  return branch.ok ? branch.stdout.trim() : '';
}

function inspectUpdate(runner = spawnSync) {
  const repository = runGit(['rev-parse', '--is-inside-work-tree'], runner);
  if (!repository.ok || repository.stdout.trim() !== 'true') return { state: 'unsupported', message: 'La actualización segura requiere un clon Git de BOT-SHADOW.' };
  const remote = runGit(['config', '--get', `branch.${currentBranch(runner)}.remote`], runner);
  const upstream = runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], runner);
  if (!remote.ok || remote.stdout.trim() !== 'origin' || !upstream.ok || !upstream.stdout.trim().startsWith('origin/')) return { state: 'blocked', message: 'La rama actual no sigue origin; la actualización automática fue cancelada.' };
  const dirty = runGit(['status', '--porcelain=v1', '-z'], runner);
  if (!dirty.ok) return { state: 'error', message: 'No se pudo comprobar el estado local.' };
  if (dirty.stdout) return { state: 'dirty', message: 'Hay cambios locales o archivos sin seguimiento. No se actualizó para protegerlos.' };
  const fetched = runGit(['fetch', '--quiet', 'origin'], runner);
  if (!fetched.ok) return { state: 'offline', message: 'No se pudo consultar origin. Se conserva la versión instalada.' };
  const target = upstream.stdout.trim();
  const counts = runGit(['rev-list', '--left-right', '--count', `HEAD...${target}`], runner);
  if (!counts.ok) return { state: 'error', message: 'No se pudo comparar la versión local con origin.' };
  const [ahead = 0, behind = 0] = counts.stdout.trim().split(/\s+/).map(Number);
  if (ahead > 0) return { state: 'diverged', message: 'La rama local tiene commits propios o divergencia. Actualización cancelada para revisión manual.' };
  if (!behind) return { state: 'current', message: 'BOT-SHADOW está actualizado.' };
  const changed = runGit(['diff', '--name-only', '--no-renames', '-z', `HEAD..${target}`], runner);
  if (!changed.ok) return { state: 'error', message: 'No se pudo revisar los archivos de la actualización.' };
  const protectedFiles = changed.stdout.split('\0').filter(Boolean).filter(isProtected);
  if (protectedFiles.length) return { state: 'protected', message: `La actualización toca archivos protegidos: ${protectedFiles.join(', ')}. Revisión manual requerida.` };
  return { state: 'available', target, behind, message: `Hay una actualización aprobada de BOT-SHADOW (${behind} cambios).` };
}

function prepareDependencies(target, runner = spawnSync) {
  const stage = path.join(ROOT, `.botshadow-update-staging-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(stage, { recursive: true });
    for (const file of ['package.json', 'package-lock.json', '.npmrc']) {
      const content = runGit(['show', `${target}:${file}`], runner);
      if (content.ok) fs.writeFileSync(path.join(stage, file), content.stdout);
      else if (file === 'package.json') throw new Error('package.json no disponible');
    }
    const npm = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: stage, stdio: 'inherit', shell: process.platform === 'win32',
    });
    if (npm.status !== 0 || !fs.existsSync(path.join(stage, 'node_modules'))) throw new Error('npm install falló');
    return { stage, nodeModules: path.join(stage, 'node_modules') };
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true });
    return { error };
  }
}

function activateDependencies(prepared) {
  const active = path.join(ROOT, 'node_modules');
  const backup = path.join(ROOT, `.botshadow-node_modules-backup-${process.pid}-${Date.now()}`);
  try {
    if (fs.existsSync(active)) fs.renameSync(active, backup);
    fs.renameSync(prepared.nodeModules, active);
    return { active, backup: fs.existsSync(backup) ? backup : null };
  } catch (error) {
    try { if (!fs.existsSync(active) && fs.existsSync(backup)) fs.renameSync(backup, active); } catch {}
    return { error };
  }
}

function restoreDependencies(active) {
  try { if (fs.existsSync(active.active)) fs.rmSync(active.active, { recursive: true, force: true }); } catch {}
  try { if (active.backup && fs.existsSync(active.backup)) fs.renameSync(active.backup, active.active); } catch {}
}

function discardStage(prepared, active) {
  try { if (active?.backup) fs.rmSync(active.backup, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(prepared.stage, { recursive: true, force: true }); } catch {}
}

function applyUpdate(info, runner = spawnSync) {
  if (info.state !== 'available') return { ...info, updated: false };
  const oldHead = runGit(['rev-parse', 'HEAD'], runner);
  if (!oldHead.ok) return { state: 'error', updated: false, message: 'No se pudo guardar la versión actual.' };
  const depsChanged = runGit(['diff', '--quiet', oldHead.stdout.trim(), info.target, '--', 'package.json', 'package-lock.json'], runner).status !== 0;
  const prepared = depsChanged ? prepareDependencies(info.target, runner) : null;
  if (prepared?.error) return { state: 'dependencies-failed', updated: false, message: 'No se pudieron preparar dependencias nuevas. Se conserva la versión instalada.' };
  const active = prepared ? activateDependencies(prepared) : null;
  if (active?.error) {
    discardStage(prepared);
    return { state: 'dependencies-failed', updated: false, message: 'No se pudieron activar dependencias nuevas. Se conserva la versión instalada.' };
  }
  const merged = runGit(['merge', '--ff-only', info.target], runner);
  if (!merged.ok) {
    if (active) restoreDependencies(active);
    if (prepared) discardStage(prepared);
    return { state: 'failed', updated: false, message: 'La actualización no se pudo aplicar; se conserva la versión anterior.' };
  }
  if (prepared) discardStage(prepared, active);
  return { state: 'updated', updated: true, message: depsChanged ? 'BOT-SHADOW actualizado y dependencias instaladas.' : 'BOT-SHADOW actualizado.' };
}

async function main() {
  const info = inspectUpdate();
  console.log(info.message);
  if (info.state !== 'available') return 0;
  if (!process.argv.includes('--yes')) {
    if (!process.stdin.isTTY) return 0;
    const readline = require('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise(resolve => rl.question('¿Quieres actualizar ahora? Escribe si o no y presiona Enter: ', resolve));
    rl.close();
    if (!/^s(i|í)?$/i.test(String(answer).trim())) return 0;
  }
  const result = applyUpdate(info);
  console.log(result.message);
  return result.updated ? 2 : 0;
}

if (require.main === module) main().then(code => process.exit(code)).catch((error) => {
  console.log(`No se pudo actualizar de forma segura (${error.message}). Se conserva la versión instalada.`);
  process.exit(0);
});

module.exports = { PROTECTED_PATHS, isProtected, inspectUpdate, applyUpdate, runGit };
