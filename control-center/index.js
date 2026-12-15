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
const logger = require('../utils/logger');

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
  telemetryIntervalMs = 5000,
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
  bridge.attachRuntime({ getSession, getReconnectAttempts, purgaService });
  const policyEngine = createPolicyEngine({ db, store, registry });
  const providerService = createProviderService({ store });

  setTempMaxAgeResolver(() => {
    const hours = Number(db.getSetting('tempMaxAgeHours')) || 2;
    return Math.max(0.5, hours) * 60 * 60 * 1000;
  });

  const unsubDownloads = subscribeDownloadEvents(ev => {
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
        module: 'runtime',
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
    store,
    registry,
    host,
    port,
  });

  const listening = await server.start();

  async function stop() {
    unsubscribeLogger();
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
    server,
    listening,
    stop,
  };
}

module.exports = { startControlCenter };
