'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { redactSensitive, redactText } = require('./security');
const { integrationStore } = require('../config/integration');
const { resolveFfmpegPath } = require('../utils/ffmpegBin');

function normalizeForFingerprint(text) {
  return String(text || '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '<uuid>')
    .replace(/\b\d{4,}\b/g, '<num>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 250);
}

function createErrorCenter(db, { telemetry = null, env = process.env, store = integrationStore, rootDir = path.resolve(__dirname, '..') } = {}) {
  const listeners = new Set();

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
          suggestion: 'Configura GROQ_API_KEY desde la sección Descargas e IA o mediante shadow.cmd set GROQ_API_KEY.',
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
    if (!fs.existsSync(path.join(rootDir, 'baileys_auth_info', 'creds.json'))) {
      findings.push({
        severity: 'warning',
        code: 'missing_whatsapp_creds',
        title: 'Credenciales de WhatsApp ausentes',
        suggestion: 'Vincula el dispositivo desde la consola de arranque de SHADOW.',
      });
    } else if (!whatsappConnected) {
      findings.push({
        severity: 'info',
        code: 'whatsapp_disconnected',
        title: 'WhatsApp no está conectado en este momento',
        suggestion: 'Revisa el estado de reconexión o los eventos de conexión en Logs y Errores.',
      });
    }
    const ffmpegRes = spawnSync(resolveFfmpegPath(env), ['-version'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (ffmpegRes.error || ffmpegRes.status !== 0) {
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
        suggestion: 'Revisa procesos multimedia concurrentes o descargas activas en la sección Rendimiento.',
      });
    }
    const openErrors = db.listErrors({ status: 'open', limit: 20 }).items;
    const repeated = openErrors.filter(err => err.count >= 5);
    if (repeated.length) {
      findings.push({
        severity: 'error',
        code: 'repeated_open_errors',
        title: `${repeated.length} error(es) abierto(s) con alta repetición`,
        suggestion: 'Revisa los detalles y el stack trace en el Centro de Errores para corregir la causa raíz.',
      });
    }
    return findings;
  }

  function readRecentLogs({ file = 'combined', level = '', search = '', limit = 120 } = {}) {
    const filename = file === 'error' ? 'error.log' : 'combined.log';
    const fullPath = path.join(rootDir, 'logs', filename);
    if (!fs.existsSync(fullPath)) return { file: filename, items: [] };
    const stat = fs.statSync(fullPath);
    const maxRead = 256 * 1024;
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
