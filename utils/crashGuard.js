'use strict';

// Último recurso ante errores no controlados. Un fallo aislado se registra y el bot sigue;
// una ráfaga termina el proceso para que el supervisor arranque uno limpio.
const fs = require('fs');
const path = require('path');

const EXIT = Object.freeze({ STOP: 42, RESTART: 43, STORAGE_LOST: 44, CRASH_LOOP: 1 });
const BURST_WINDOW_MS = 60_000;
const BURST_LIMIT = 25;
const STORAGE_CHECK_MS = 15_000;
const STORAGE_STRIKES = 3;

function createCrashGuard({
  logger, root, exit = code => process.exit(code), now = () => Date.now(), exists = fs.existsSync,
  burstLimit = BURST_LIMIT, onFatal = () => {},
} = {}) {
  let handling = false;
  let exiting = false;
  let strikes = 0;
  let timer = null;
  const recent = [];
  const anchor = path.join(root, 'package.json');

  function leave(code, reason) {
    if (exiting) return;
    exiting = true;
    try { onFatal(code, reason); } catch {}
    // exit directo: si el disco o la consola fallan no conviene esperar a nadie.
    exit(code);
  }

  function handle(kind, error) {
    if (handling || exiting) return;
    handling = true;
    try {
      const at = now();
      recent.push(at);
      while (recent.length && at - recent[0] > BURST_WINDOW_MS) recent.shift();
      try { logger.error(`${kind}: ${error?.stack || error}`); } catch {}
      if (recent.length >= burstLimit) {
        if (!exists(anchor)) return leave(EXIT.STORAGE_LOST, 'almacenamiento retirado');
        try { logger.error(`[crashGuard] ${recent.length} errores no controlados en un minuto. Se reinicia el proceso.`); } catch {}
        leave(EXIT.CRASH_LOOP, 'ráfaga de errores');
      }
    } finally {
      handling = false;
    }
  }

  function checkStorage() {
    if (exists(anchor)) { strikes = 0; return true; }
    strikes++;
    if (strikes >= STORAGE_STRIKES) leave(EXIT.STORAGE_LOST, 'almacenamiento retirado');
    return false;
  }

  return {
    handle,
    checkStorage,
    install(target = process) {
      target.on('unhandledRejection', reason => handle('Promesa sin controlar', reason));
      target.on('uncaughtException', error => handle('Excepción sin controlar', error));
      timer = setInterval(checkStorage, STORAGE_CHECK_MS);
      timer.unref?.();
    },
    dispose() { if (timer) clearInterval(timer); timer = null; },
    recentCount: () => recent.length,
  };
}

module.exports = { createCrashGuard, EXIT };
