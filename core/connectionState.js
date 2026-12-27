'use strict';

// Decide qué hacer ante cada cierre de WhatsApp y guarda el estado que ven el panel y #shadow.
// Es lógica pura: index.js pone los sockets y los temporizadores.
const STABLE_MS = 60_000;
const BASE_DELAY_MS = 5000;
const MAX_DELAY_MS = 5 * 60_000;
const CONFLICT_WINDOW_MS = 15 * 60_000;
const CONFLICT_LIMIT = 4;
const QR_ROUNDS = 10;

const CODES = {
  401: ['logged_out', 'WhatsApp cerró la sesión de este dispositivo. Hay que vincularlo otra vez.'],
  403: ['forbidden', 'WhatsApp suspendió o restringió este número.'],
  408: ['transient', 'WhatsApp dejó de responder a tiempo.'],
  411: ['logged_out', 'La sesión no es compatible con el modo multidispositivo. Hay que vincularla otra vez.'],
  428: ['transient', 'La conexión se cerró de forma temporal.'],
  440: ['conflict', 'Otra instancia abrió esta misma sesión de WhatsApp.'],
  500: ['transient', 'WhatsApp rechazó la sesión de forma temporal.'],
  503: ['transient', 'El servicio de WhatsApp no está disponible en este momento.'],
  515: ['restart', 'WhatsApp pidió reabrir la conexión.'],
};

function describeCode(code) {
  const known = CODES[code];
  return { kind: known?.[0] || 'transient', text: known?.[1] || 'La conexión se cerró sin un motivo conocido.' };
}

function createConnectionMonitor({ now = () => Date.now(), random = Math.random } = {}) {
  const state = {
    phase: 'starting',
    code: null,
    detail: 'Preparando la conexión.',
    attempts: 0,
    qrRounds: 0,
    reconnects: 0,
    openedAt: null,
    closedAt: null,
    nextRetryAt: null,
    qr: null,
    qrAt: null,
    since: now(),
  };
  let conflicts = [];

  function set(phase, extra = {}) {
    if (state.phase !== phase) state.since = now();
    Object.assign(state, { phase }, extra);
  }

  return {
    state,
    connecting() {
      if (state.phase !== 'qr') set('connecting', { nextRetryAt: null, detail: 'Conectando con WhatsApp.' });
    },
    qr(value) {
      set('qr', { qr: value, qrAt: now(), nextRetryAt: null, detail: 'Escanea el código QR para vincular WhatsApp.' });
    },
    open() {
      set('open', { code: null, qr: null, qrAt: null, qrRounds: 0, openedAt: now(), nextRetryAt: null, detail: 'WhatsApp conectado.' });
    },
    /** Devuelve { retry, delayMs, kind, text }. Los intentos solo se olvidan tras un minuto estable. */
    close(code, { linked = true } = {}) {
      const at = now();
      const { kind, text } = describeCode(code);
      const wasOpen = state.phase === 'open';
      if (wasOpen && at - state.openedAt >= STABLE_MS) state.attempts = 0;
      if (wasOpen) state.reconnects++;
      state.closedAt = at;
      const stop = (phase, detail) => {
        set(phase, { code, detail, qr: null, qrAt: null, nextRetryAt: null });
        return { retry: false, delayMs: 0, kind, text: detail };
      };
      if (kind === 'logged_out') return stop('logged_out', text);
      if (kind === 'forbidden') return stop('forbidden', text);
      if (!linked && kind !== 'restart') {
        state.qrRounds++;
        if (state.qrRounds >= QR_ROUNDS) return stop('qr_expired', 'Nadie escaneó el QR. Pide uno nuevo desde el panel o reinicia SHADOW.');
        const delayMs = 3000;
        set('connecting', { code, detail: 'Renovando el código QR.', qr: null, nextRetryAt: at + delayMs });
        return { retry: true, delayMs, kind: 'qr', text: 'El código QR venció; se genera otro.' };
      }
      let delayMs;
      if (kind === 'conflict') {
        conflicts = [...conflicts.filter(t => at - t < CONFLICT_WINDOW_MS), at];
        if (conflicts.length >= CONFLICT_LIMIT) {
          conflicts = [];
          return stop('conflict', 'Otra instancia usa esta misma sesión. Cierra la otra copia de SHADOW y pulsa Reconectar.');
        }
        delayMs = 60_000 * conflicts.length;
      } else if (kind === 'restart') {
        state.attempts = 0;
        delayMs = 1000;
      } else {
        const base = Math.min(BASE_DELAY_MS * (2 ** state.attempts), MAX_DELAY_MS);
        delayMs = Math.round(base * (1 + random() * 0.2));
        state.attempts++;
      }
      set('reconnecting', { code, detail: text, nextRetryAt: at + delayMs });
      return { retry: true, delayMs, kind, text };
    },
    failed(message) {
      const base = Math.min(BASE_DELAY_MS * (2 ** state.attempts), MAX_DELAY_MS);
      state.attempts++;
      const delayMs = Math.round(base * (1 + random() * 0.2));
      set('reconnecting', { detail: String(message || 'No se pudo iniciar la conexión.').slice(0, 200), nextRetryAt: now() + delayMs });
      return delayMs;
    },
    resetForManualRetry() { state.attempts = 0; state.qrRounds = 0; conflicts = []; },
    stopping() { set('stopping', { detail: 'Cerrando SHADOW.', nextRetryAt: null, qr: null }); },
    snapshot() { return { ...state }; },
  };
}

module.exports = { createConnectionMonitor, describeCode };
