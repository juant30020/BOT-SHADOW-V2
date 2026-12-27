'use strict';

const { ControlCenterDB } = require('./db');
const { createAuthService } = require('./auth');
const { createTelemetryService } = require('./telemetry');
const { createErrorCenter } = require('./errors');
const { createControlCenterBridge } = require('./bridge');
const { createPolicyEngine } = require('./policyEngine');
const { createProviderService } = require('./providers');
const { createControlCenterServer } = require('./server');
const { subscribeAiMetrics } = require('../services/aiProvider');
const { subscribeDownloadEvents } = require('../plugins/downloads');
const { setTempMaxAgeResolver } = require('../utils/tempCleaner');
const { createTunnelService } = require('./tunnel');
const { createBackupService } = require('../services/backupService');
const { groupDataStore } = require('../services/groupDataStore');
const { identity } = require('../services/identity');
const { aiQuota } = require('../services/aiQuota');
const { DATA_DIR } = require('../config/paths');
const { writeFileAtomicSync } = require('../utils/persistence');
const logger = require('../utils/logger');
const path = require('path');

const MAINTENANCE_MS = 60 * 60_000;
const BACKUP_EVERY_MS = 24 * 60 * 60_000;

async function startControlCenter({
  dbFile,
  bootstrapPasswordFile,
  host,
  port,
  store,
  registry,
  notificationCenter,
  getSession,
  getReconnectAttempts,
  purgaService,
  queueDepth = () => 0,
  controls = {},
  flushRuntime = () => {},
  telemetryIntervalMs = 2000,
} = {}) {
  const db = new ControlCenterDB(dbFile);
  await db.open();

  const auth = createAuthService(db, { bootstrapPasswordFile });
  auth.ensureInitialized();

  const telemetry = createTelemetryService(db);
  const errorCenter = createErrorCenter(db, { telemetry, store });
  const bridge = createControlCenterBridge({
    db,
    telemetry,
    errorCenter,
    store,
    registry,
    notificationCenter,
  });
  const detachConfigSync = bridge.attachConfigSync?.() || (() => {});
  bridge.attachRuntime({ getSession, getReconnectAttempts, purgaService, controls });
  bridge.hydrateIdentities();
  const policyEngine = createPolicyEngine({ db, store, registry });
  const providerService = createProviderService({ store });

  const backups = createBackupService({
    flush: async () => {
      db.flush();
      groupDataStore.flushAll();
      if (identity.saver?.dirty) identity.saver.flushSync();
      if (aiQuota.saver.dirty) aiQuota.saver.flushSync();
      await flushRuntime();
    },
  });
  let announcedUrl = null;
  const tunnel = createTunnelService({
    onChange: state => {
      bridge.publishOperation({ operationId: 'tunnel', kind: 'tunnel', status: state.phase, stage: state.error || state.phase });
      if (state.phase === 'online' && state.url && state.url !== announcedUrl) {
        announcedUrl = state.url;
        bridge.shareUrl(state.url);
      }
    },
  });

  // Retención, alertas viejas y respaldo diario. Antes la limpieza solo ocurría al pulsar un botón.
  async function maintain() {
    try { db.pruneOldRecords(); } catch (error) { logger.warn(`[panel] No se pudo limpiar el historial: ${error.message}`); }
    if (db.getSetting('autoBackup') === false) return;
    const last = (await backups.list()).find(item => item.reason === 'auto' && item.valid);
    if (last && Date.now() - last.createdAt < BACKUP_EVERY_MS) return;
    try {
      const made = await backups.create({ reason: 'auto' });
      await backups.prune(Number(db.getSetting('backupKeep')) || 5);
      logger.info(`[respaldos] Copia diaria verificada: ${made.name} (${made.files} archivos).`);
    } catch (error) {
      logger.error(`[respaldos] No se pudo crear la copia diaria: ${error.message}`);
    }
  }
  // El primer turno espera a que la conexión se asiente.
  const firstMaintenance = setTimeout(maintain, 5 * 60_000);
  const maintenance = setInterval(maintain, MAINTENANCE_MS);
  firstMaintenance.unref?.();
  maintenance.unref?.();

  setTempMaxAgeResolver(() => {
    const hours = Number(db.getSetting('tempMaxAgeHours')) || 2;
    return Math.max(0.5, hours) * 60 * 60 * 1000;
  });

  const unsubDownloads = subscribeDownloadEvents(ev => {
    bridge.publishOperation(ev);
    if (ev.status === 'ok' || ev.status === 'error') {
      db.recordDownload(ev);
      telemetry.recordStage({
        kind: 'download',
        name: ev.command,
        module: 'downloads',
        provider: ev.platform,
        groupJid: String(ev.chatId || '').endsWith('@g.us') ? ev.chatId : null,
        durationMs: ev.latencyMs || 0,
        ok: ev.status === 'ok',
      });
    }
  });

  const unsubAi = subscribeAiMetrics(metric => {
    telemetry.recordStage({
      kind: 'ai',
      name: metric.model || metric.provider,
      module: 'ai',
      provider: metric.provider,
      durationMs: metric.durationMs || 0,
      ok: metric.ok,
      meta: {
        contextChars: metric.contextChars,
        outputChars: metric.outputChars,
        promptTokens: metric.promptTokens,
        completionTokens: metric.completionTokens,
        totalTokens: metric.totalTokens,
      },
    });
  });

  const unsubscribeLogger = logger.subscribe(entry => {
    if (entry.level === 'error' || entry.level === 'warn') {
      errorCenter.capture({
        level: entry.level,
        module: /^\[([\p{L}\d _-]{2,30})\]/u.exec(entry.message || '')?.[1]?.toLowerCase() || 'runtime',
        errorType: entry.level === 'error' ? 'LoggedError' : 'LoggedWarning',
        message: entry.message,
        stack: entry.stack,
      });
    }
  });

  telemetry.start(() => ({
    queuePending: queueDepth(),
    whatsappConnected: Boolean(getSession?.()?.connected),
  }), telemetryIntervalMs);

  const server = createControlCenterServer({
    db,
    auth,
    telemetry,
    errorCenter,
    bridge,
    providerService,
    backups,
    tunnel,
    notificationCenter,
    store,
    registry,
    host,
    port,
  });

  const listening = await server.start();
  try { writeFileAtomicSync(path.join(DATA_DIR, 'panel.json'), JSON.stringify({ port: listening.port, protocol: listening.protocol, pid: process.pid })); } catch {}
  if (db.getSetting('tunnelEnabled')) {
    const blocker = auth.remoteBlocker();
    if (blocker) logger.warn(`[túnel] No se abrió el acceso remoto: ${blocker}`);
    else tunnel.start({ port: listening.port, protocol: listening.protocol }).catch(error => logger.warn(`[túnel] ${error.message}`));
  }

  async function stop() {
    clearTimeout(firstMaintenance);
    clearInterval(maintenance);
    tunnel.stop();
    unsubscribeLogger();
    detachConfigSync();
    unsubDownloads();
    unsubAi();
    telemetry.stop();
    await server.stop();
    db.close();
  }

  return {
    db,
    auth,
    telemetry,
    errorCenter,
    bridge,
    policyEngine,
    providerService,
    backups,
    tunnel,
    server,
    listening,
    stop,
  };
}

module.exports = { startControlCenter };
