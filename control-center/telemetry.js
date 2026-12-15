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

function createTelemetryService(db, { now = () => Date.now(), rootDir = path.resolve(__dirname, '..') } = {}) {
  const startedAt = now();
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  let prevCpu = process.cpuUsage();
  let prevCpuAt = Date.now();
  let prevElu = performance.eventLoopUtilization();
  let timer = null;
  let lastSnapshot = null;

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
  const alertCooldowns = new Map();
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
    const cpuCores = Math.max(1, os.cpus()?.length || 1);
    const cpuPercent = Number(Math.min(100, (((cpuDelta.user + cpuDelta.system) / 1000) / (elapsedMs * cpuCores)) * 100).toFixed(1));

    const elu = performance.eventLoopUtilization(prevElu);
    prevElu = performance.eventLoopUtilization();
    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const disk = readDiskStats(rootDir);

    const snapshot = {
      at: ts,
      uptimeSec: Math.floor((ts - startedAt) / 1000),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: {
        cores: cpuCores,
        processPercent: cpuPercent,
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

    lastSnapshot = snapshot;
    evaluateAlerts(snapshot);
    for (const fn of listeners) {
      try { fn(snapshot); } catch {}
    }
    return snapshot;
  }

  function triggerAlert(rule, severity, message, value, threshold) {
    const ts = now();
    const lastAt = alertCooldowns.get(rule) || 0;
    if (ts - lastAt < 5 * 60_000) return null;
    alertCooldowns.set(rule, ts);
    return db.recordAlert({ rule, severity, message, value, threshold });
  }

  function evaluateAlerts(snapshot) {
    const thresholds = db.getSetting('alerts') || {};
    if (thresholds.cpuPercent && snapshot.cpu.processPercent >= thresholds.cpuPercent) {
      triggerAlert('high_cpu', 'warning', `Uso de CPU elevado (${snapshot.cpu.processPercent}%).`, snapshot.cpu.processPercent, thresholds.cpuPercent);
    }
    if (thresholds.ramPercent && snapshot.memory.systemUsedPercent >= thresholds.ramPercent) {
      triggerAlert('high_ram', 'warning', `Uso de RAM del sistema elevado (${snapshot.memory.systemUsedPercent}%).`, snapshot.memory.systemUsedPercent, thresholds.ramPercent);
    }
    if (thresholds.eventLoopLagMs && snapshot.eventLoop.lagP95Ms >= thresholds.eventLoopLagMs) {
      triggerAlert('event_loop_lag', 'warning', `Event Loop Lag p95 elevado (${snapshot.eventLoop.lagP95Ms} ms).`, snapshot.eventLoop.lagP95Ms, thresholds.eventLoopLagMs);
    }
    if (thresholds.queueBacklog && snapshot.queuePending >= thresholds.queueBacklog) {
      triggerAlert('queue_backlog', 'warning', `Cola de operaciones acumulada (${snapshot.queuePending} pendientes).`, snapshot.queuePending, thresholds.queueBacklog);
    }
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
    getRecentActivity: (limit = 30) => recentActivity.slice(0, limit),
    onSnapshot(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

module.exports = { createTelemetryService, summarizeSamples, readDiskStats };
