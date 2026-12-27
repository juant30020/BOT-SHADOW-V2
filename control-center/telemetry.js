'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { monitorEventLoopDelay, performance } = require('perf_hooks');

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeSamples(samples) {
  if (!samples.length) {
    return { count: 0, okCount: 0, errorCount: 0, minMs: 0, maxMs: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  }
  const durations = samples.map(s => Number(s.duration_ms ?? s.durationMs) || 0).sort((a, b) => a - b);
  const sum = durations.reduce((acc, v) => acc + v, 0);
  const okCount = samples.filter(s => s.ok !== false && s.ok !== 0).length;
  return {
    count: durations.length,
    okCount,
    errorCount: durations.length - okCount,
    minMs: Number(durations[0].toFixed(2)),
    maxMs: Number(durations[durations.length - 1].toFixed(2)),
    avgMs: Number((sum / durations.length).toFixed(2)),
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    p99Ms: percentile(durations, 99),
  };
}

function readCpuTotals(cpus = os.cpus()) {
  if (!Array.isArray(cpus) || !cpus.length) return { total: 0, idle: 0, cores: 0 };
  return cpus.reduce((acc, cpu) => {
    const times = cpu?.times || {};
    const idle = Number(times.idle) || 0;
    const total = ['user', 'nice', 'sys', 'idle', 'irq']
      .reduce((sum, key) => sum + (Number(times[key]) || 0), 0);
    acc.total += total;
    acc.idle += idle;
    acc.cores++;
    return acc;
  }, { total: 0, idle: 0, cores: 0 });
}

function readDiskStats(targetDir = path.resolve(__dirname, '..')) {
  try {
    if (typeof fs.statfsSync === 'function') {
      const stats = fs.statfsSync(targetDir);
      const blockSize = Number(stats.bsize) || 4096;
      const totalBytes = Number(stats.blocks) * blockSize;
      const freeBytes = Number(stats.bavail ?? stats.bfree) * blockSize;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      return {
        available: true,
        totalBytes,
        freeBytes,
        usedBytes,
        usedPercent: totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0,
      };
    }
  } catch {}
  return { available: false, totalBytes: 0, freeBytes: 0, usedBytes: 0, usedPercent: 0 };
}

const LOOP_WINDOW_MS = 60_000;
const DISK_TTL_MS = 30_000;
const HISTORY_STEP_MS = 10_000;
const HISTORY_POINTS = 360;

function createTelemetryService(db, { now = () => Date.now(), rootDir = path.resolve(__dirname, '..') } = {}) {
  const startedAt = now();
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  let prevCpu = process.cpuUsage();
  let prevCpuAt = Date.now();
  let prevSystemCpu = readCpuTotals();
  let prevElu = performance.eventLoopUtilization();
  let timer = null;
  let lastSnapshot = null;
  let diskCache = null;
  let loopWindowAt = Date.now();
  let latencyCheckedAt = 0;
  let commandP95 = 0;
  const history = [];

  const counters = {
    totalMessages: 0,
    totalCommands: 0,
    totalErrors: 0,
    reconnects: 0,
    msgTimestamps: [],
    cmdTimestamps: [],
    errTimestamps: [],
  };
  const recentActivity = [];
  const alertState = new Map();
  const listeners = new Set();

  function pruneWindow(arr, cutoff) {
    while (arr.length && arr[0] < cutoff) arr.shift();
  }

  function pushActivity(entry) {
    recentActivity.unshift({ ...entry, at: entry.at || now() });
    if (recentActivity.length > 100) recentActivity.length = 100;
  }

  function recordMessage() {
    const ts = now();
    counters.totalMessages++;
    counters.msgTimestamps.push(ts);
    pruneWindow(counters.msgTimestamps, ts - 60_000);
  }

  function recordCommand({ command, module = 'core', groupJid = null, durationMs, ok = true, meta = {} }) {
    const ts = now();
    counters.totalCommands++;
    counters.cmdTimestamps.push(ts);
    pruneWindow(counters.cmdTimestamps, ts - 60_000);
    db.recordPerfSample({
      kind: 'command',
      name: command,
      module,
      groupJid,
      durationMs,
      ok,
      meta,
    });
    pushActivity({ type: 'command', command, module, groupJid, durationMs, ok, at: ts });
  }

  function recordStage({ kind, name, module = null, provider = null, groupJid = null, durationMs, ok = true, meta = {} }) {
    db.recordPerfSample({ kind, name, module, provider, groupJid, durationMs, ok, meta });
  }

  function recordErrorMetric() {
    const ts = now();
    counters.totalErrors++;
    counters.errTimestamps.push(ts);
    pruneWindow(counters.errTimestamps, ts - 60_000);
  }

  function recordReconnect() {
    counters.reconnects++;
  }

  function systemSnapshot({ queuePending = 0, whatsappConnected = false } = {}) {
    const ts = now();
    pruneWindow(counters.msgTimestamps, ts - 60_000);
    pruneWindow(counters.cmdTimestamps, ts - 60_000);
    pruneWindow(counters.errTimestamps, ts - 60_000);

    const wallNow = Date.now();
    const elapsedMs = Math.max(1, wallNow - prevCpuAt);
    const cpuDelta = process.cpuUsage(prevCpu);
    prevCpu = process.cpuUsage();
    prevCpuAt = wallNow;
    const cpuNow = readCpuTotals(os.cpus());
    const totalDelta = Math.max(0, cpuNow.total - prevSystemCpu.total);
    const idleDelta = Math.max(0, cpuNow.idle - prevSystemCpu.idle);
    prevSystemCpu = cpuNow;
    const cpuCores = Math.max(1, cpuNow.cores || 1);
    const processPercent = Number(Math.min(100, (((cpuDelta.user + cpuDelta.system) / 1000) / (elapsedMs * cpuCores)) * 100).toFixed(1));
    const systemPercent = totalDelta > 0
      ? Number(Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100)).toFixed(1))
      : 0;

    const elu = performance.eventLoopUtilization(prevElu);
    prevElu = performance.eventLoopUtilization();
    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    // Consultar el disco USB cada segundo era trabajo inútil: el espacio libre cambia despacio.
    if (!diskCache || wallNow - diskCache.at > DISK_TTL_MS) diskCache = { at: wallNow, value: readDiskStats(rootDir) };
    const disk = diskCache.value;

    const snapshot = {
      at: ts,
      uptimeSec: Math.floor((ts - startedAt) / 1000),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: {
        cores: cpuCores,
        systemPercent,
        processPercent,
      },
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        systemTotalBytes: totalMem,
        systemFreeBytes: freeMem,
        systemUsedPercent: totalMem > 0 ? Number(((usedMem / totalMem) * 100).toFixed(1)) : 0,
      },
      disk,
      eventLoop: {
        lagMeanMs: Number((loopDelay.mean / 1e6).toFixed(2)) || 0,
        lagP95Ms: Number((loopDelay.percentile(95) / 1e6).toFixed(2)) || 0,
        lagMaxMs: Number((loopDelay.max / 1e6).toFixed(2)) || 0,
        utilization: Number((elu.utilization * 100).toFixed(1)),
      },
      rates: {
        messagesPerMin: counters.msgTimestamps.length,
        commandsPerMin: counters.cmdTimestamps.length,
        errorsPerMin: counters.errTimestamps.length,
      },
      totals: {
        messages: counters.totalMessages,
        commands: counters.totalCommands,
        errors: counters.totalErrors,
        reconnects: counters.reconnects,
      },
      queuePending,
      whatsappConnected,
    };

    // Sin reiniciarlo, el histograma mezclaba el arranque con el momento actual.
    if (wallNow - loopWindowAt > LOOP_WINDOW_MS) { loopDelay.reset(); loopWindowAt = wallNow; }
    if (!history.length || ts - history.at(-1).at >= HISTORY_STEP_MS) {
      history.push({
        at: ts, cpu: systemPercent, process: processPercent, ram: snapshot.memory.systemUsedPercent,
        rss: mem.rss, lag: snapshot.eventLoop.lagP95Ms, messages: snapshot.rates.messagesPerMin,
        commands: snapshot.rates.commandsPerMin, errors: snapshot.rates.errorsPerMin, queue: queuePending,
      });
      if (history.length > HISTORY_POINTS) history.shift();
    }
    lastSnapshot = snapshot;
    evaluateAlerts(snapshot);
    for (const fn of listeners) {
      try { fn(snapshot); } catch {}
    }
    return snapshot;
  }

  // Una alerta por regla: se abre al superar el umbral y se cierra sola cuando la causa desaparece.
  function checkAlert(rule, value, threshold, message) {
    const firing = Boolean(threshold) && value >= threshold;
    const known = alertState.get(rule);
    if (firing) {
      if (known !== true) {
        db.resolveAlerts?.(rule);
        db.recordAlert({ rule, severity: 'warning', message, value, threshold });
        alertState.set(rule, true);
      }
    } else if (known !== false && (known === undefined || !threshold || value < threshold * 0.9)) {
      db.resolveAlerts?.(rule);
      alertState.set(rule, false);
    }
  }

  function evaluateAlerts(snapshot) {
    const limits = db.getSetting('alerts') || {};
    const ts = now();
    if (limits.p95LatencyMs && ts - latencyCheckedAt > 60_000) {
      latencyCheckedAt = ts;
      const recent = db.queryPerfSamples({ kind: 'command', since: ts - 15 * 60_000, limit: 500 });
      commandP95 = recent.length >= 10 ? summarizeSamples(recent).p95Ms : 0;
    }
    checkAlert('high_cpu', snapshot.cpu.processPercent, limits.cpuPercent, `SHADOW usa mucho procesador (${snapshot.cpu.processPercent}%).`);
    checkAlert('high_ram', snapshot.memory.systemUsedPercent, limits.ramPercent, `Memoria del equipo casi llena (${snapshot.memory.systemUsedPercent}%).`);
    checkAlert('event_loop_lag', snapshot.eventLoop.lagP95Ms, limits.eventLoopLagMs, `SHADOW tarda en atender (${snapshot.eventLoop.lagP95Ms} ms de espera interna).`);
    checkAlert('queue_backlog', snapshot.queuePending, limits.queueBacklog, `Hay ${snapshot.queuePending} operaciones en espera.`);
    checkAlert('slow_commands', commandP95, limits.p95LatencyMs, `Los comandos están lentos (p95 ${Math.round(commandP95)} ms).`);
  }

  function queryMetrics(filters = {}) {
    const samples = db.queryPerfSamples(filters);
    return {
      summary: summarizeSamples(samples),
      samples: samples.slice(0, 200),
    };
  }

  function start(getContext = () => ({}), intervalMs = 5000) {
    loopDelay.enable();
    if (timer) return;
    timer = setInterval(() => {
      try {
        const ctx = getContext() || {};
        systemSnapshot(ctx);
      } catch {}
    }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    try { loopDelay.disable(); } catch {}
  }

  return {
    start,
    stop,
    recordMessage,
    recordCommand,
    recordStage,
    recordErrorMetric,
    recordReconnect,
    pushActivity,
    systemSnapshot,
    queryMetrics,
    getLastSnapshot: () => lastSnapshot || systemSnapshot(),
    getHistory: () => history.slice(),
    getRecentActivity: (limit = 30) => recentActivity.slice(0, limit),
    onSnapshot(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

module.exports = { createTelemetryService, summarizeSamples, readCpuTotals, readDiskStats };
