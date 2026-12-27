'use strict';

require('../config/env').loadEnv();
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const qrcode = require('qrcode-terminal');
const { integrationStore } = require('../config/integration');
const { setEnvValue } = require('./set-env-value');

const { ROOT, ENV_FILE, DATA_DIR, AUTH_DIR, BACKUPS_DIR, QR_FILE, LOG_DIR, STATE_DIR } = require('../config/paths');
const { isNodeProcess } = require('../utils/instanceLock');
const supervisor = require('./shadow-supervisor');
const { createBackupService } = require('../services/backupService');

const SUPERVISOR = path.join('scripts', 'shadow-supervisor.js');

const ALLOWED_SETTINGS = new Set([
  'AI_PROVIDER', 'GROQ_BASE_URL', 'GROQ_API_KEY', 'GROQ_MODEL',
  'WAKAFY_BASE_URL', 'WAKAFY_BASE', 'WAKAFY_API_KEY', 'WAKAFY_AI_PATH',
  'WAKAFY_AI_MODEL', 'OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_MODEL',
  'DOWNLOAD_MAX_BYTES', 'YTDLP_PATH', 'INSTALOADER_PATH', 'FFMPEG_PATH',
  'FFPROBE_PATH', 'OWNER_NUMBERS', 'BOT_ADMIN_NUMBERS', 'PAIRING_NUMBER',
  'AI_FALLBACK', 'GROQ_FALLBACK_MODELS', 'AI_TIMEOUT_SECONDS', 'AI_MAX_OUTPUT_TOKENS', 'AI_MEMORY_TURNS',
  'AI_USER_DAILY_LIMIT', 'AI_TOTAL_DAILY_LIMIT', 'CLOUDFLARED_PATH', 'CLOUDFLARE_TUNNEL_TOKEN', 'CLOUDFLARE_PUBLIC_URL',
]);

const SECRET_SETTINGS = new Set(['GROQ_API_KEY', 'WAKAFY_API_KEY', 'OPENAI_API_KEY', 'CLOUDFLARE_TUNNEL_TOKEN']);

const COMMANDS = [
  ['start | stop | restart', 'Encender, detener o reiniciar SHADOW'],
  ['status', 'Ver si está en marcha y su configuración'],
  ['panel', 'Abrir el Control Center'],
  ['panel-reset', 'Recuperar el acceso al panel si olvidaste la clave'],
  ['qr', 'Mostrar el QR pendiente'],
  ['relink', 'Vincular WhatsApp de nuevo (guarda la sesión actual)'],
  ['backup', 'Crear un respaldo verificado'],
  ['backups', 'Ver los respaldos'],
  ['restore NOMBRE', 'Restaurar un respaldo (o "ultimo", o un ZIP antiguo)'],
  ['logs', 'Ver los últimos errores'],
  ['setup', 'Configurar paso a paso'],
  ['set N | get N', 'Cambiar o ver un ajuste'],
  ['provider | models', 'Elegir proveedor o modelo de IA'],
  ['diagnose', 'Probar Groq y Wakafy'],
  ['prepare', 'Revisar Node.js, FFmpeg y dependencias'],
  ['audit | test', 'Auditar comandos o ejecutar las pruebas'],
  ['menu', 'Menú con números'],
];

function printHelp() {
  console.log('\nSHADOW · node scripts/shadow-cli.js <comando>\n');
  for (const [name, text] of COMMANDS) console.log(`  ${name.padEnd(24)}${text}`);
  console.log('');
}

const running = () => ['.shadow-instance.lock', '.shadow-supervisor.lock']
  .some(file => { const lock = supervisor.readLock(path.join(STATE_DIR, file)); return Boolean(lock && isNodeProcess(lock.pid)); });

function tail(file, lines) {
  try {
    const { size } = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(size, 128 * 1024));
      fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
      return buffer.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-lines);
    } finally { fs.closeSync(fd); }
  } catch { return []; }
}

function showLogs() {
  for (const [name, lines] of [['supervisor.log', 12], ['error.log', 15]]) {
    console.log(`\n--- ${name} ---`);
    const found = tail(path.join(LOG_DIR, name), lines);
    console.log(found.length ? found.map(line => line.slice(0, 300)).join('\n') : 'Vacío.');
  }
  return 0;
}

async function openPanel() {
  const port = await supervisor.resolvePanelPort();
  const url = `${process.env.SHADOW_PANEL_TLS_KEY && process.env.SHADOW_PANEL_TLS_CERT ? 'https' : 'http'}://127.0.0.1:${port}`;
  const alive = () => fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2500) }).then(res => res.ok, () => false);
  if (!await alive()) {
    if (running()) console.log('SHADOW está en marcha; esperando a que el panel responda...');
    else {
      if (!await askYesNo('SHADOW está detenido. ¿Encenderlo ahora?', true)) return 0;
      if (runNodeScript(SUPERVISOR, ['start-bg'])) return 1;
    }
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !await alive()) await new Promise(resolve => setTimeout(resolve, 700));
    if (!await alive()) {
      console.log(`[ERROR] El panel no respondió en ${url}. Mira los errores con: node scripts/shadow-cli.js logs`);
      return 1;
    }
  }
  const { spawn } = require('child_process');
  const [program, args] = process.platform === 'win32' ? ['explorer.exe', [url]]
    : process.env.PREFIX?.includes('com.termux') ? ['termux-open-url', [url]] : ['xdg-open', [url]];
  spawn(program, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  console.log(`[OK] Panel: ${url}`);
  return 0;
}

function panelReset() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, '.panel-reset'), new Date().toISOString(), { mode: 0o600 });
  console.log('[OK] En el próximo arranque se creará una clave nueva y se quitará la verificación en dos pasos.');
  console.log('La clave quedará en data/.panel-initial-password. Reinicia SHADOW para aplicarlo.');
  return 0;
}

async function listBackups() {
  const items = await createBackupService().list();
  if (!items.length) console.log('Todavía no hay respaldos. Crea uno con: node scripts/shadow-cli.js backup');
  for (const item of items) console.log(`  ${item.name}  ${item.files} archivos, ${(item.bytes / 1048576).toFixed(1)} MB${item.valid ? '' : '  (dañado)'}`);
  return items;
}

async function restore(target) {
  if (!target) { console.log('[ERROR] Indica el respaldo:'); await listBackups(); return 1; }
  if (running()) { console.log('[ERROR] Detén SHADOW antes de restaurar: node scripts/shadow-cli.js stop'); return 1; }
  if (/\.zip$/i.test(target)) {
    if (process.platform !== 'win32') { console.log('[ERROR] Los ZIP antiguos solo se restauran en Windows.'); return 1; }
    if (process.stdin.isTTY && !await askYesNo('Se reemplazarán los datos actuales, con copia previa. ¿Continuar?')) return 0;
    const { spawnSync } = require('child_process');
    return spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'restore-shadow.ps1'), '-Archive', path.resolve(target)], { stdio: 'inherit' }).status ?? 1;
  }
  const service = createBackupService();
  const name = /^(ultimo|último|latest)$/i.test(target) ? (await service.list()).find(item => item.valid && item.reason !== 'previo')?.name : target;
  if (!name) { console.log('[ERROR] No hay respaldos.'); return 1; }
  if (process.stdin.isTTY && !await askYesNo(`Se reemplazarán los datos actuales con ${name}. Antes se guarda una copia. ¿Continuar?`)) {
    console.log('[CANCELADO] No se cambió nada.');
    return 0;
  }
  const result = await service.restore(name);
  console.log(`[OK] ${result.restored} archivos restaurados. Los datos anteriores quedaron en backups/${result.safety}.`);
  return 0;
}

/** Menú con números. Vive aquí y no en el .bat: funciona igual en Windows y en Termux. */
async function menu() {
  const autostart = action => {
    const { spawnSync } = require('child_process');
    return spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'windows-task-scheduler.ps1'), '-Action', action], { stdio: 'inherit' }).status ?? 1;
  };
  const options = [
    ['Encender SHADOW', async () => { const code = runNodeScript(SUPERVISOR, ['start-bg']); await new Promise(resolve => setTimeout(resolve, 4000)); if (fs.existsSync(QR_FILE)) showQr(); return code; }],
    ['Abrir el Control Center', openPanel],
    ['Detener SHADOW', () => runNodeScript(SUPERVISOR, ['stop'])],
    ['Reiniciar SHADOW', () => runNodeScript(SUPERVISOR, ['restart'])],
    ['Diagnosticar', () => { runNodeScript(path.join('scripts', 'check-installation.js')); return dispatch(['diagnose']); }],
    ['Crear un respaldo', () => dispatch(['backup'])],
    ['Restaurar un respaldo', async () => { await listBackups(); const name = await ask('Nombre, "ultimo" o ruta de un ZIP antiguo (Intro para volver): '); return name ? restore(name) : 0; }],
    ['Ver errores recientes', showLogs],
    ['Reparar la instalación', () => { const code = runNodeScript(SUPERVISOR, ['repair']); return runNodeScript(path.join('scripts', 'check-installation.js')) || code; }],
    ['Inicio automático con Windows', async () => {
      if (process.platform !== 'win32') { console.log('Solo para Windows. En Android usa Termux:Boot.'); return 0; }
      autostart('status');
      const answer = (await ask('A para activar, Q para quitar, Intro para volver: ')).toLowerCase();
      return answer === 'a' ? autostart('install') : answer === 'q' ? autostart('uninstall') : 0;
    }],
    ['Vincular WhatsApp de nuevo', relink],
    ['Recuperar el acceso al panel', panelReset],
    ['Configurar paso a paso', () => setup()],
  ];
  for (;;) {
    console.clear();
    console.log('SHADOW CONTROL CENTER\n');
    runNodeScript(SUPERVISOR, ['status']);
    console.log('');
    options.forEach(([text], index) => console.log(`  ${String(index + 1).padStart(2)}. ${text}`));
    console.log('   0. Salir\n');
    const answer = await ask('Elige una opción: ');
    if (answer === '0' || answer === null) return 0;
    const option = options[Number(answer) - 1];
    if (!option) continue;
    console.log('');
    try { await option[1](); } catch (error) { console.log(`[ERROR] ${error.message}`); }
    if (await ask('\nIntro para volver al menú. ') === null) return 0;
  }
}

function ensureEnv() {
  if (fs.existsSync(ENV_FILE)) return;
  const example = path.join(ROOT, '.env.example');
  if (!fs.existsSync(example)) throw new Error('No existe .env ni .env.example.');
  fs.copyFileSync(example, ENV_FILE);
  fs.chmodSync?.(ENV_FILE, 0o600);
  console.log('[OK] Se creo .env desde .env.example sin modificar claves existentes.');
}

function ask(question, options = {}) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise(resolve => {
    // Sin entrada disponible (ventana cerrada) se devuelve null y el menú termina en vez de repetirse.
    rl.once('close', () => resolve(null));
    rl.question(question, answer => {
      resolve(String(answer || '').trim());
      rl.close();
    });
  });
}

function askYesNo(question, defaultYes = false) {
  return ask(`${question} (${defaultYes ? 'S/n' : 's/N'}): `).then(answer => {
    if (!answer) return defaultYes;
    return /^s|si|y|yes$/i.test(answer);
  });
}

function askSecret(question) {
  if (!process.stdin.isTTY) return ask(question);
  return new Promise(resolve => {
    process.stdout.write(question);
    let value = '';
    const onData = chunk => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\r' || char === '\n') {
          process.stdin.off('data', onData);
          if (process.stdin.setRawMode) process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write('\n');
          resolve(value.trim());
          return;
        }
        if (char === '\u0003') process.exit(130);
        if (char === '\u007f' || char === '\b') {
          if (value) value = value.slice(0, -1);
          return;
        }
        value += char;
      }
    };
    if (process.stdin.setRawMode) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

function mask(name) {
  const value = process.env[name];
  if (!value) return 'no configurada';
  if (SECRET_SETTINGS.has(name)) return 'configurada (oculta)';
  return value;
}

function status() {
  const config = integrationStore.get();
  console.log('\n[SHADOW · Estado general]');
  console.log(`Rama/carpeta: ${ROOT}`);
  console.log(`Prefijo global: ${config.prefixes?.[0] || '#'}`);
  console.log(`Configuracion inicial: ${config.setupComplete ? 'completa' : 'pendiente'}`);
  console.log(`IA: ${config.providers.ai}`);
  console.log(`Descargas: ${config.providers.downloads}`);
  console.log(`Groq key: ${mask('GROQ_API_KEY')}`);
  console.log(`Groq model: ${process.env.GROQ_MODEL || 'no configurado'}`);
  console.log(`Wakafy key: ${mask('WAKAFY_API_KEY')}`);
  console.log(`Propietarios: ${process.env.OWNER_NUMBERS || 'no configurados'}`);
  console.log(`Sesion WhatsApp: ${fs.existsSync(AUTH_DIR) ? 'existe' : 'ausente'}\n`);
}

async function groqModels() {
  const key = String(process.env.GROQ_API_KEY || '').trim();
  if (!key) {
    console.log('[CLAVE AUSENTE] Configura GROQ_API_KEY primero.');
    return 1;
  }
  const base = String(process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  timer.unref?.();
  try {
    const response = await fetch(new URL('models', base.endsWith('/') ? base : `${base}/`), {
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      signal: controller.signal,
      redirect: 'error',
    });
    if (!response.ok) {
      console.log(`[ERROR ${response.status}] No se pudo listar Groq. No se muestran credenciales.`);
      return 1;
    }
    const result = await response.json();
    const models = Array.isArray(result?.data) ? result.data.map(item => item.id).filter(Boolean) : [];
    if (!models.length) {
      console.log('[SIN MODELOS] La cuenta no devolvió modelos activos.');
      return 1;
    }
    console.log('[MODELOS ACTIVOS]');
    models.forEach((model, index) => console.log(`${index + 1}. ${model}`));
    if (process.stdin.isTTY) {
      const selected = await ask('Numero o ID del modelo a usar (Enter para cancelar): ');
      if (!selected) return 0;
      const model = /^\d+$/.test(selected) ? models[Number(selected) - 1] : selected;
      if (!model || !models.includes(model)) {
        console.log('[MODELO INVALIDO] Selecciona un modelo activo de la lista.');
        return 1;
      }
      setEnvValue(ENV_FILE, 'GROQ_MODEL', model);
      process.env.GROQ_MODEL = model;
      console.log(`[OK] GROQ_MODEL configurado como ${model}.`);
    }
    return 0;
  } catch (error) {
    console.log(`[ERROR] ${error.name === 'AbortError' ? 'Tiempo agotado consultando Groq.' : 'No se pudo contactar Groq.'}`);
    return 1;
  } finally {
    clearTimeout(timer);
  }
}

async function setup(firstRun = false) {
  ensureEnv();
  integrationStore.load();
  const config = integrationStore.get();
  if (firstRun && config.setupComplete) return 0;

  console.log('\n============================================================');
  console.log(firstRun ? '  Primera configuracion de SHADOW' : '  Configurar SHADOW');
  console.log('============================================================');
  console.log('Puedes cambiar todos los datos despues con: npm run shadow');
  console.log('Pulsa Enter para conservar el valor actual.\n');

  const owner = await ask(`Numero del propietario (actual: ${process.env.OWNER_NUMBERS || 'vacío'}): `);
  if (owner) {
    const digits = owner.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return console.log('[ERROR] Numero invalido.') || 1;
    setEnvValue(ENV_FILE, 'OWNER_NUMBERS', digits);
    process.env.OWNER_NUMBERS = digits;
    integrationStore.update(next => { next.identity.ownerNumber = digits; });
  }

  const pairing = await ask(`Numero de WhatsApp del bot, opcional (actual: ${process.env.PAIRING_NUMBER || 'vacío'}): `);
  if (pairing) {
    const digits = pairing.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return console.log('[ERROR] Numero de vinculacion invalido.') || 1;
    setEnvValue(ENV_FILE, 'PAIRING_NUMBER', digits);
    process.env.PAIRING_NUMBER = digits;
  }

  const ia = await ask(`Proveedor de IA [groq/wakafy/openai-compatible] (actual: ${config.providers.ai}): `);
  if (ia && ['groq', 'wakafy', 'openai-compatible'].includes(ia.toLowerCase())) {
    const provider = ia.toLowerCase();
    integrationStore.update(next => { next.providers.ai = provider; });
    process.env.AI_PROVIDER = provider;
  }

  const groqKey = await askSecret('Clave GROQ_API_KEY (Enter para conservar; no se mostrara al escribir): ');
  if (groqKey) {
    setEnvValue(ENV_FILE, 'GROQ_API_KEY', groqKey);
    process.env.GROQ_API_KEY = groqKey;
  }

  if (process.env.GROQ_API_KEY) {
    await groqModels();
  } else {
    console.log('[INFO] Groq quedo pendiente hasta configurar una clave.');
  }

  const wakafyKey = await askSecret(`Clave personal Wakafy (Enter para conservar o usar @waka:alpha): `);
  if (wakafyKey) {
    setEnvValue(ENV_FILE, 'WAKAFY_API_KEY', wakafyKey);
    process.env.WAKAFY_API_KEY = wakafyKey;
  }

  const downloads = await ask(`Proveedor de descargas [wakafy] (actual: ${config.providers.downloads}): `);
  if (downloads === 'wakafy') {
    integrationStore.update(next => { next.providers.downloads = 'wakafy'; });
  }

  const prefix = await ask(`Prefijo global (actual: ${config.prefixes?.[0] || '#'}): `);
  if (prefix) {
    if (!/^[^\p{L}\p{N}\s]{1,4}$/u.test(prefix)) return console.log('[ERROR] Prefijo invalido.') || 1;
    integrationStore.update(next => { next.prefixes = [prefix]; });
  }

  integrationStore.update(next => { next.setupComplete = true; });
  console.log('\n[OK] Configuracion inicial guardada.');
  status();
  console.log('Siguiente paso recomendado: npm run shadow diagnose');
  return 0;
}

function runNodeScript(relative, args = []) {
  const { spawnSync } = require('child_process');
  const result = spawnSync(process.execPath, [relative, ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  return typeof result.status === 'number' ? result.status : 1;
}

function showQr() {
  const qrFile = QR_FILE;
  if (!fs.existsSync(qrFile)) {
    console.log('[INFO] Todavia no hay un QR pendiente. Inicia SHADOW sin sesion y espera unos segundos.');
    return 1;
  }
  const qr = fs.readFileSync(qrFile, 'utf8').trim();
  if (!qr) {
    console.log('[INFO] qr.txt esta vacio; espera a que WhatsApp genere un QR nuevo.');
    return 1;
  }
  console.log('\n[SHADOW] Escanea este QR desde WhatsApp > Dispositivos vinculados.\n');
  qrcode.generate(qr, { small: true });
  return 0;
}

async function relink() {
  if (!await askYesNo('SHADOW se detendrá y pedirá un QR nuevo. La sesión actual se guarda en backups. ¿Continuar?')) {
    console.log('[CANCELADO] La sesión no se modificó.');
    return 0;
  }
  const stopped = runNodeScript(SUPERVISOR, ['stop']);
  if (stopped !== 0) {
    console.log('[ERROR] No se pudo detener SHADOW de forma controlada.');
    return stopped;
  }
  const archived = archiveSession();
  console.log(archived ? `[OK] Sesión anterior guardada en backups/${path.basename(archived)}.` : '[OK] No había una sesión guardada.');
  const code = runNodeScript(SUPERVISOR, ['start-bg']);
  if (code) return code;
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline && !fs.existsSync(QR_FILE)) await new Promise(resolve => setTimeout(resolve, 700));
  return showQr();
}

/** Aparta la sesión; nunca la borra. */
function archiveSession({ authDir = AUTH_DIR, backupsDir = BACKUPS_DIR, qrFile = QR_FILE } = {}) {
  try { fs.unlinkSync(qrFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!fs.existsSync(authDir)) return null;
  const target = path.join(backupsDir, `sesion-whatsapp-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(backupsDir, { recursive: true });
  fs.renameSync(authDir, target);
  return target;
}

async function setProvider(kind, provider) {
  integrationStore.load();
  const next = integrationStore.get();
  if (kind === 'ia' || kind === 'ai') {
    if (!['groq', 'wakafy', 'openai-compatible'].includes(provider)) {
      console.log('[ERROR] IA valida: groq, wakafy, openai-compatible.');
      return 1;
    }
    integrationStore.update(current => { current.providers.ai = provider; });
    setEnvValue(ENV_FILE, 'AI_PROVIDER', provider);
    process.env.AI_PROVIDER = provider;
    console.log(`[OK] IA configurada como ${provider}.`);
    if (provider === 'groq' && !process.env.GROQ_API_KEY) console.log('[PENDIENTE] Configura GROQ_API_KEY y GROQ_MODEL.');
    if (provider === 'groq' && !process.env.GROQ_MODEL) console.log('[PENDIENTE] Ejecuta: npm run shadow models');
    return 0;
  }
  if (kind === 'descargas' || kind === 'downloads') {
    if (provider !== 'wakafy') {
      console.log('[ERROR] El proveedor multimedia disponible actualmente es wakafy.');
      return 1;
    }
    integrationStore.update(current => { current.providers.downloads = 'wakafy'; });
    console.log('[OK] Descargas configuradas como Wakafy.');
    return 0;
  }
  console.log('[ERROR] Uso: provider ia <groq|wakafy|openai-compatible|listar> o provider descargas wakafy');
  return 1;
}

async function dispatch(args) {
  const command = (args[0] || '').toLowerCase();
  if (command === 'menu' || (!command && process.stdin.isTTY)) return menu();
  if (!command || command === 'help') return printHelp(), 0;
  if (command === 'panel') return openPanel();
  if (command === 'panel-reset') return panelReset();
  if (command === 'logs') return showLogs();
  if (command === 'backup') {
    // Con el bot en marcha los datos recientes se guardan solos cada pocos segundos.
    const made = await createBackupService().create();
    console.log(`[OK] Respaldo verificado: backups/${made.name} (${made.files} archivos, ${(made.bytes / 1048576).toFixed(1)} MB).`);
    return 0;
  }
  if (command === 'backups') return await listBackups(), 0;
  if (command === 'restore') return restore(args.slice(1).join(' ').trim());
  if (command === 'stop' || command === 'restart') return runNodeScript(SUPERVISOR, [command]);
  if (command === 'start') return runNodeScript(SUPERVISOR, ['start-bg']);
  if (command === 'setup') return setup(args.includes('--first-run'));
  if (command === 'status') { runNodeScript(SUPERVISOR, ['status']); return status(), 0; }
  if (command === 'get') {
    const name = String(args[1] || '').toUpperCase();
    if (!ALLOWED_SETTINGS.has(name)) {
      console.log('[ERROR] Configuracion no permitida.');
      return 1;
    }
    console.log(`${name}=${mask(name)}`);
    return 0;
  }
  if (command === 'set') {
    const name = String(args[1] || '').toUpperCase();
    let value = args.slice(2).join(' ').trim();
    if (!ALLOWED_SETTINGS.has(name)) {
      console.log('[ERROR] Configuracion no permitida.');
      return 1;
    }
    if (SECRET_SETTINGS.has(name) && value) {
      console.log(`[ERROR] No pases ${name} como argumento: podría quedar en el historial de CMD. Ejecuta "node scripts/shadow-cli.js set ${name}" y escríbela en el indicador seguro.`);
      return 1;
    }
    if (!value) value = SECRET_SETTINGS.has(name) ? await askSecret(`Nuevo valor para ${name}: `) : await ask(`Nuevo valor para ${name}: `);
    if (!value) {
      console.log('[CANCELADO] No se cambio el valor.');
      return 0;
    }
    setEnvValue(ENV_FILE, name, value);
    process.env[name] = value;
    console.log(`[OK] ${name} actualizado${SECRET_SETTINGS.has(name) ? ' sin mostrar el secreto' : ''}.`);
    return 0;
  }
  if (command === 'provider') {
    const kind = args[1]?.toLowerCase();
    let provider = args[2]?.toLowerCase();
    if (kind === 'ia' && (!provider || provider === 'listar')) {
      const config = integrationStore.get();
      console.log(`IA activa: ${config.providers.ai}`);
      console.log(`Descargas activas: ${config.providers.downloads}`);
      console.log('Proveedores de IA soportados: groq, wakafy, openai-compatible');
      console.log(`Groq key: ${process.env.GROQ_API_KEY ? 'configurada' : 'no configurada'}`);
      console.log(`Groq model: ${process.env.GROQ_MODEL || 'no configurado'}`);
      console.log('Disponibilidad externa: sin comprobar; ejecuta "node scripts/shadow-cli.js diagnose".');
      return 0;
    }
    return setProvider(kind, provider);
  }
  if (command === 'models') return groqModels();
  if (command === 'qr') return showQr();
  if (command === 'groq') return runNodeScript(path.join('scripts', 'diagnose-groq.js'));
  if (command === 'wakafy') return runNodeScript(path.join('scripts', 'diagnose-wakafy.js'));
  if (command === 'diagnose') {
    const groqStatus = runNodeScript(path.join('scripts', 'diagnose-groq.js'));
    const wakafyStatus = runNodeScript(path.join('scripts', 'diagnose-wakafy.js'));
    return groqStatus || wakafyStatus ? 1 : 0;
  }
  if (command === 'test') return runNodeScript('--test');
  if (command === 'audit') {
    const commandsStatus = runNodeScript(path.join('scripts', 'audit-commands.js'));
    const wakaruStatus = runNodeScript(path.join('scripts', 'audit-wakaru-reference.js'));
    return commandsStatus || wakaruStatus ? 1 : 0;
  }
  if (command === 'prepare') return runNodeScript(path.join('scripts', 'check-installation.js'));
  if (command === 'relink' || command === 'revincular') return relink();
  console.log(`[ERROR] Comando no reconocido: ${command}`);
  printHelp();
  return 1;
}

if (require.main === module) {
  dispatch(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    console.error(`[ERROR] ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { ALLOWED_SETTINGS, SECRET_SETTINGS, setup, status, dispatch, ensureEnv, mask, relink, archiveSession };
