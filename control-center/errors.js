'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { redactSensitive, redactText } = require('./security');
const { integrationStore } = require('../config/integration');
const { resolveFfmpegPath } = require('../utils/ffmpegBin');
const { LOG_DIR, AUTH_DIR } = require('../config/paths');
const { persistenceStats } = require('../utils/persistence');
const { pluginHealth } = require('../core/pluginCatalog');
const { aiHealth } = require('../services/aiProvider');

const FFMPEG_TTL_MS = 10 * 60_000;

function normalizeForFingerprint(text) {
  return String(text || '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '<uuid>')
    .replace(/\b\d{4,}\b/g, '<num>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 250);
}

function createErrorCenter(db, { telemetry = null, env = process.env, store = integrationStore, rootDir = null } = {}) {
  const listeners = new Set();
  const logDir = rootDir ? path.join(rootDir, 'logs') : LOG_DIR;
  const authDir = rootDir ? path.join(rootDir, 'baileys_auth_info') : AUTH_DIR;
  const ffmpeg = { ok: true, at: 0 };

  // En segundo plano y con memoria: antes cada visita al panel detenía el bot para probar FFmpeg.
  function probeFfmpeg() {
    if (Date.now() - ffmpeg.at < FFMPEG_TTL_MS) return;
    ffmpeg.at = Date.now();
    execFile(resolveFfmpegPath(env), ['-version'], { timeout: 8000, windowsHide: true }, error => { ffmpeg.ok = !error; });
  }

  function capture({
    level = 'error',
    module = 'core',
    groupJid = null,
    errorType = 'Error',
    message,
    stack = null,
    context = {},
  }) {
    const safeMsg = redactText(message || 'Error sin detalle').slice(0, 2000);
    const safeStack = stack ? redactText(stack).slice(0, 8000) : null;
    const safeCtx = redactSensitive(context || {});
    const fingerprint = crypto
      .createHash('sha256')
      .update(`${level}|${module}|${errorType}|${normalizeForFingerprint(safeMsg)}`)
      .digest('hex')
      .slice(0, 32);
    const correlationId = `err-${crypto.randomBytes(6).toString('hex')}`;
    const record = db.recordError({
      fingerprint,
      correlationId,
      level,
      module,
      groupJid,
      errorType,
      message: safeMsg,
      stack: safeStack,
      context: safeCtx,
    });
    if (level === 'error') telemetry?.recordErrorMetric?.();
    for (const fn of listeners) {
      try { fn(record); } catch {}
    }
    return record;
  }

  function runDiagnostics({ whatsappConnected = false, telemetrySnapshot = null } = {}) {
    const config = store.get();
    const findings = [];
    if (config.providers?.ai === 'groq') {
      if (!String(env.GROQ_API_KEY || '').trim()) {
        findings.push({
          severity: 'warning',
          code: 'missing_groq_key',
          title: 'GROQ_API_KEY no configurada',
          suggestion: 'Configura GROQ_API_KEY desde la sección Proveedores y modelos o mediante node scripts/shadow-cli.js set GROQ_API_KEY.',
        });
      }
      if (!String(env.GROQ_MODEL || '').trim()) {
        findings.push({
          severity: 'warning',
          code: 'missing_groq_model',
          title: 'GROQ_MODEL no seleccionado',
          suggestion: 'Consulta modelos activos de Groq y selecciona un modelo disponible.',
        });
      }
    }
    if (!fs.existsSync(path.join(authDir, 'creds.json'))) {
      findings.push({
        severity: 'warning',
        code: 'missing_whatsapp_creds',
        title: 'Credenciales de WhatsApp ausentes',
        suggestion: 'Abre WhatsApp y conexiones y escanea el código QR.',
      });
    } else if (!whatsappConnected) {
      findings.push({
        severity: 'info',
        code: 'whatsapp_disconnected',
        title: 'WhatsApp no está conectado en este momento',
        suggestion: 'Revisa el estado de reconexión o los eventos en Logs.',
      });
    }
    for (const item of pluginHealth().filter(plugin => !plugin.ok)) {
      findings.push({
        severity: 'error', code: 'module_failed', title: `El módulo ${item.name} no se pudo cargar`,
        suggestion: `${redactText(item.error || 'Error desconocido')}. Los demás módulos siguen funcionando.`,
      });
    }
    const saving = persistenceStats();
    if (saving.failing) {
      findings.push({
        severity: 'error', code: 'storage_failing', title: 'No se pueden guardar datos en el disco',
        suggestion: `${redactText(saving.lastError || '')} Los cambios siguen en memoria: revisa la unidad antes de cerrar SHADOW.`,
      });
    }
    for (const item of aiHealth().filter(entry => entry.pausedUntil)) {
      const reasons = { auth: 'la clave no es válida', forbidden: 'la cuenta no tiene permiso', model: 'el modelo ya no está disponible', quota: 'se agotó la cuota', rate: 'se alcanzó el límite por minuto' };
      findings.push({
        severity: 'warning', code: 'ai_paused', title: `IA en pausa: ${item.provider} · ${item.model || 'modelo predeterminado'}`,
        suggestion: `Motivo: ${reasons[item.kind] || 'fallos repetidos'}. Revisa Proveedores y modelos.`,
      });
    }
    probeFfmpeg();
    if (!ffmpeg.ok) {
      findings.push({
        severity: 'error',
        code: 'missing_ffmpeg',
        title: 'FFmpeg no disponible o no ejecutable',
        suggestion: 'Instala FFmpeg o configura FFMPEG_PATH en .env para habilitar stickers y videos.',
      });
    }
    const snap = telemetrySnapshot || telemetry?.getLastSnapshot?.();
    if (snap?.disk?.available && snap.disk.freeBytes < 500 * 1024 * 1024) {
      findings.push({
        severity: snap.disk.freeBytes < 100 * 1024 * 1024 ? 'error' : 'warning',
        code: 'low_disk_space',
        title: `Espacio en disco reducido (${Math.round(snap.disk.freeBytes / 1048576)} MB libres)`,
        suggestion: 'Limpia archivos temporales, respaldos antiguos o logs para evitar fallos de escritura.',
      });
    }
    if (snap?.eventLoop?.lagP95Ms >= 120) {
      findings.push({
        severity: 'warning',
        code: 'high_event_loop_lag',
        title: `Event Loop Lag p95 elevado (${snap.eventLoop.lagP95Ms} ms)`,
        suggestion: 'Revisa procesos multimedia concurrentes o descargas activas en Rendimiento.',
      });
    }
    const openErrors = db.listErrors({ status: 'open', limit: 20 }).items;
    const repeatLimit = Number(db.getSetting?.('alerts')?.repeatedErrorCount) || 5;
    const repeated = openErrors.filter(err => err.level === 'error' && err.count >= repeatLimit);
    if (repeated.length) {
      findings.push({
        severity: 'error',
        code: 'repeated_open_errors',
        title: `${repeated.length} error(es) abierto(s) con alta repetición`,
        suggestion: 'Revisa los detalles y el stack trace en Logs para corregir la causa raíz.',
      });
    }
    return findings;
  }

  function readRecentLogs({ file = 'combined', level = '', search = '', limit = 120 } = {}) {
    const filename = file === 'error' ? 'error.log' : 'combined.log';
    const fullPath = path.join(logDir, filename);
    if (!fs.existsSync(fullPath)) return { file: filename, items: [] };
    const stat = fs.statSync(fullPath);
    const maxRead = 1024 * 1024;
    const start = Math.max(0, stat.size - maxRead);
    const fd = fs.openSync(fullPath, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    const lines = text.split(/\r?\n/).filter(Boolean);
    if (start > 0 && lines.length) lines.shift();
    const needle = String(search || '').trim().toLowerCase();
    const targetLevel = String(level || '').trim().toLowerCase();
    const parsed = [];
    for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i--) {
      const line = lines[i];
      let item;
      try {
        const json = JSON.parse(line);
        item = {
          level: String(json.level || 'info').toLowerCase(),
          message: redactText(json.message || ''),
          timestamp: json.timestamp || '',
        };
      } catch {
        item = { level: 'info', message: redactText(line), timestamp: '' };
      }
      if (targetLevel && item.level !== targetLevel) continue;
      if (needle && !`${item.level} ${item.message} ${item.timestamp}`.toLowerCase().includes(needle)) continue;
      parsed.push(item);
    }
    return { file: filename, items: parsed };
  }

  function exportReport(filters = {}) {
    const errors = db.listErrors({ ...filters, limit: 1000, offset: 0 });
    return {
      exportedAt: new Date().toISOString(),
      total: errors.total,
      items: errors.items.map(item => redactSensitive(item)),
    };
  }

  return {
    capture,
    runDiagnostics,
    readRecentLogs,
    exportReport,
    list: (filters) => db.listErrors(filters),
    updateStatus: (id, status) => db.updateErrorStatus(id, status),
    onError(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

module.exports = { createErrorCenter };
