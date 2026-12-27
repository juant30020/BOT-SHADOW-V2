'use strict';

// Única fuente de rutas de estado. El código vive en ROOT; el estado (datos, logs, sesión)
// vive en STATE_DIR, que por defecto es la misma carpeta. Las pruebas usan siempre un
// directorio temporal propio para no tocar jamás los datos reales del bot.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const IS_TEST = Boolean(process.env.NODE_TEST_CONTEXT)
  || /[\\/]test[\\/][^\\/]+\.test\.c?js$/.test(process.argv[1] || '');

function resolveStateDir(env = process.env) {
  if (env.SHADOW_STATE_DIR) return path.resolve(env.SHADOW_STATE_DIR);
  if (IS_TEST) return path.join(os.tmpdir(), `shadow-test-state-${process.pid}`);
  return ROOT;
}

const STATE_DIR = resolveStateDir();
const inState = (...parts) => path.join(STATE_DIR, ...parts);

if (IS_TEST && !process.env.SHADOW_STATE_DIR) {
  process.on('exit', () => {
    try { fs.rmSync(STATE_DIR, { recursive: true, force: true }); } catch {}
  });
}

// La personalidad y las notas se editan desde el panel: son estado. Con una carpeta de estado
// propia se parte de una copia, y así el original de la raíz nunca se toca desde allí.
if (STATE_DIR !== ROOT) {
  for (const name of ['soul.md', 'memory.md']) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.copyFileSync(path.join(ROOT, name), inState(name), fs.constants.COPYFILE_EXCL);
    } catch {}
  }
}

module.exports = {
  ROOT,
  STATE_DIR,
  IS_TEST,
  ISOLATED: STATE_DIR !== ROOT,
  ENV_FILE: inState('.env'),
  CONFIG_DIR: inState('config'),
  INTEGRATION_FILE: inState('config', 'integration.json'),
  OWNERS_FILE: inState('config', 'owners.json'),
  SOUND_STICKERS_FILE: inState('config', 'soundStickers.json'),
  DATA_DIR: inState('data'),
  GROUPS_DIR: inState('data', 'groups'),
  PANEL_DB_FILE: inState('data', 'control-center.sqlite'),
  PANEL_PASSWORD_FILE: inState('data', '.panel-initial-password'),
  NOTIFICATIONS_FILE: inState('data', 'notifications.json'),
  AI_MEMORY_FILE: inState('data', 'ai-memory.json'),
  SHIP_PAIR_FILE: inState('data', 'ship-pair.json'),
  IDENTITIES_FILE: inState('data', 'identities.json'),
  PURGA_DB_FILE: inState('purga', 'data', 'purga.sqlite'),
  LOG_DIR: inState('logs'),
  TEMP_DIR: inState('temp'),
  AUTH_DIR: inState('baileys_auth_info'),
  BACKUPS_DIR: inState('backups'),
  QR_FILE: inState('qr.txt'),
  SOUL_FILE: inState('soul.md'),
  GROUP_MEMORY_FILE: inState('memory.md'),
};
