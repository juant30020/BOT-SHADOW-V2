'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const { integrationStore } = require('../config/integration');
const { commandRegistry, commandPluginKey } = require('../core/commandRegistry');
const { CATEGORIES } = require('../notifications/service');
const { createProviderService } = require('./providers');
const { exportConfig, importConfig } = require('./configTransfer');
const { getTempStats, runCleanup } = require('../utils/tempCleaner');
const {
  HttpInputError,
  SlidingWindowLimiter,
  isOriginAllowed,
  readJsonBody,
  redactSensitive,
  validateGroupJid,
  validateGroupOverridePatch,
  validatePort,
} = require('./security');
const { createWebSocketHub } = require('./ws');

const PUBLIC_DIR = path.join(__dirname, 'public');
const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
]);

function sendStatic(res, entry) {
  const fullPath = path.join(PUBLIC_DIR, entry.file);
  const content = fs.readFileSync(fullPath);
  res.writeHead(200, {
    'content-type': entry.type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self' ws: wss:",
    'content-length': content.length,
  });
  res.end(content);
}

function sendJson(res, status, data, extraHeaders = {}, rawTopLevel = null) {
  const safe = redactSensitive(data);
  if (rawTopLevel && safe && typeof safe === 'object' && !Array.isArray(safe)) {
    Object.assign(safe, rawTopLevel);
  }
  const body = JSON.stringify(safe);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function createControlCenterServer({
  db,
  auth,
  telemetry,
  errorCenter,
  bridge,
  providerService,
  store = integrationStore,
  registry = commandRegistry,
  host,
  port,
  now = () => Date.now(),
} = {}) {
  const providers = providerService || createProviderService({ store });
  const apiLimiter = new SlidingWindowLimiter({ maxAttempts: 180, windowMs: 60_000, now });
  const wsHub = createWebSocketHub({
    authenticate: req => auth.authenticateRequest(req),
    isOriginAllowed,
  });

  const unsubs = [];
  if (telemetry?.onSnapshot) {
    unsubs.push(telemetry.onSnapshot(snapshot => wsHub.broadcast({ type: 'telemetry', data: redactSensitive(snapshot) })));
  }
  if (bridge?.events) {
    const onConn = data => wsHub.broadcast({ type: 'connection', data: redactSensitive(data) });
    const onAct = data => wsHub.broadcast({ type: 'activity', data: redactSensitive(data) });
    bridge.events.on('connection', onConn);
    bridge.events.on('activity', onAct);
    unsubs.push(() => {
      bridge.events.off('connection', onConn);
      bridge.events.off('activity', onAct);
    });
  }
  if (errorCenter?.onError) {
    unsubs.push(errorCenter.onError(err => wsHub.broadcast({ type: 'error', data: redactSensitive(err) })));
  }

  async function handleApi(req, res, url) {
    const ip = auth.clientIp(req);
    const rate = apiLimiter.check(ip, true);
    if (!rate.allowed) {
      return sendJson(res, 429, { error: 'Límite de solicitudes de API alcanzado.' }, { 'retry-after': String(rate.retryAfterSec) });
    }

    const pathname = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();

    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'shadow-control-center', phase: 2, wsClients: wsHub.clientCount() });
    }

    if (!isOriginAllowed(req)) {
      return sendJson(res, 403, { error: 'Origen no autorizado.' });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const result = auth.login({
        username: 'owner',
        password: String(body.password || ''),
        ip,
        userAgent: req.headers['user-agent'] || '',
      });
      if (!result.ok) {
        const headers = result.retryAfterSec ? { 'retry-after': String(result.retryAfterSec) } : {};
        return sendJson(res, result.status, { error: result.error }, headers);
      }
      return sendJson(
        res,
        200,
        { ok: true, username: result.session.username, mustChange: result.mustChange, expiresAt: result.session.expires_at },
        { 'set-cookie': result.cookie },
        { csrfToken: result.csrfToken },
      );
    }

    const session = auth.authenticateRequest(req);
    if (!session) return sendJson(res, 401, { error: 'Autenticación requerida.' });

    if (!auth.verifyCsrf(req, session)) {
      return sendJson(res, 403, { error: 'Token CSRF ausente o inválido.' });
    }

    if (method === 'GET' && pathname === '/api/auth/session') {
      return sendJson(res, 200, {
        authenticated: true,
        username: session.username,
        mustChange: session.mustChange,
        expiresAt: session.expiresAt,
      }, {}, { csrfToken: session.csrfToken });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      auth.logout(session, ip);
      wsHub.closeBySession(session.id);
      return sendJson(res, 200, { ok: true }, { 'set-cookie': auth.clearCookieHeader });
    }

    if (method === 'POST' && pathname === '/api/auth/password') {
      const body = await readJsonBody(req);
      if (!auth.verifyUserPassword(session.username, String(body.currentPassword || ''))) {
        return sendJson(res, 401, { error: 'La contraseña actual es incorrecta.' });
      }
      const updated = auth.setPassword(String(body.newPassword || ''), { username: session.username, mustChange: false, actorIp: ip });
      if (!updated.ok) return sendJson(res, updated.status, { error: updated.error });
      wsHub.disconnectAll();
      return sendJson(res, 200, { ok: true, message: 'Contraseña actualizada. Inicia sesión nuevamente.' }, { 'set-cookie': auth.clearCookieHeader });
    }

    if (method === 'GET' && pathname === '/api/dashboard') {
      const status = bridge.getStatus();
      const diagnostics = errorCenter.runDiagnostics({ whatsappConnected: status.whatsapp.connected });
      return sendJson(res, 200, {
        status,
        recentActivity: telemetry.getRecentActivity(20),
        recentErrors: db.listErrors({ limit: 10 }).items,
        recentDownloads: db.listDownloads({ limit: 10 }).items,
        alerts: db.listAlerts({ status: 'active', limit: 10 }),
        diagnostics,
      });
    }

    if (method === 'GET' && pathname === '/api/telemetry') {
      const kind = url.searchParams.get('kind') || '';
      const name = url.searchParams.get('name') || '';
      const moduleName = url.searchParams.get('module') || '';
      const provider = url.searchParams.get('provider') || '';
      const groupJid = url.searchParams.get('groupJid') || '';
      const since = Number(url.searchParams.get('since')) || 0;
      const status = bridge.getStatus();
      return sendJson(res, 200, {
        snapshot: telemetry.systemSnapshot({
          queuePending: status.telemetry?.queuePending || 0,
          whatsappConnected: status.whatsapp.connected,
        }),
        metrics: telemetry.queryMetrics({ kind, name, module: moduleName, provider, groupJid, since }),
        alerts: db.listAlerts({ limit: 30 }),
      });
    }

    if (method === 'GET' && pathname === '/api/alerts') {
      const status = url.searchParams.get('status') || '';
      return sendJson(res, 200, { items: db.listAlerts({ status, limit: 100 }) });
    }

    const alertAckMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/ack$/);
    if (method === 'POST' && alertAckMatch) {
      const updated = db.updateAlertStatus(decodeURIComponent(alertAckMatch[1]), 'acknowledged');
      if (!updated) return sendJson(res, 404, { error: 'Alerta no encontrada.' });
      db.recordAudit({ actor: session.username, action: 'ack_alert', target: updated.id, ip });
      return sendJson(res, 200, { item: updated });
    }

    if (method === 'GET' && pathname === '/api/groups') {
      const withPhotos = url.searchParams.get('photos') === '1';
      const groups = await bridge.listGroups({ withPhotos });
      return sendJson(res, 200, { items: groups });
    }

    const groupMatch = pathname.match(/^\/api\/groups\/([^/]+)$/);
    if (groupMatch) {
      const jid = decodeURIComponent(groupMatch[1]);
      if (!validateGroupJid(jid)) return sendJson(res, 400, { error: 'JID de grupo inválido.' });
      if (method === 'GET') {
        return sendJson(res, 200, bridge.getGroupEffectiveConfig(jid));
      }
      if (method === 'DELETE') {
        db.deleteGroupOverride(jid);
        if (store.get().groupFeatures?.[jid]) {
          store.update(cfg => { delete cfg.groupFeatures[jid]; });
        }
        db.recordAudit({ actor: session.username, action: 'reset_group_override', target: jid, ip });
        return sendJson(res, 200, bridge.getGroupEffectiveConfig(jid));
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const cleanPatch = validateGroupOverridePatch(body);
        const existing = db.getGroupOverride(jid)?.config || {};
        const merged = {
          ...existing,
          ...cleanPatch,
          modules: cleanPatch.modules ? { ...(existing.modules || {}), ...cleanPatch.modules } : existing.modules,
          tools: cleanPatch.tools ? { ...(existing.tools || {}), ...cleanPatch.tools } : existing.tools,
          providers: cleanPatch.providers === null
            ? null
            : cleanPatch.providers
              ? { ...(existing.providers || {}), ...cleanPatch.providers }
              : existing.providers,
        };
        db.setGroupOverride(jid, merged);
        if (cleanPatch.tools || cleanPatch.welcomeMessage !== undefined || cleanPatch.goodbyeMessage !== undefined) {
          store.update(cfg => {
            cfg.groupFeatures[jid] = {
              ...(cfg.groupFeatures[jid] || {}),
              ...(cleanPatch.tools || {}),
              ...(cleanPatch.welcomeMessage !== undefined ? { welcomeMessage: cleanPatch.welcomeMessage || '' } : {}),
              ...(cleanPatch.goodbyeMessage !== undefined ? { goodbyeMessage: cleanPatch.goodbyeMessage || '' } : {}),
            };
          });
        }
        db.recordAudit({ actor: session.username, action: 'update_group_override', target: jid, details: cleanPatch, ip });
        return sendJson(res, 200, bridge.getGroupEffectiveConfig(jid));
      }
    }

    const groupRefreshMatch = pathname.match(/^\/api\/groups\/([^/]+)\/refresh$/);
    if (method === 'POST' && groupRefreshMatch) {
      const jid = decodeURIComponent(groupRefreshMatch[1]);
      if (!validateGroupJid(jid)) return sendJson(res, 400, { error: 'JID de grupo inválido.' });
      const data = await bridge.refreshGroup(jid);
      return sendJson(res, 200, data);
    }

    if (method === 'GET' && pathname === '/api/contacts') {
      const search = url.searchParams.get('search') || '';
      const groupJid = url.searchParams.get('group') || '';
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      return sendJson(res, 200, db.listContacts({ search, groupJid, limit, offset }));
    }

    const contactPhotoMatch = pathname.match(/^\/api\/contacts\/([^/]+)\/photo$/);
    if (method === 'GET' && contactPhotoMatch) {
      const jid = decodeURIComponent(contactPhotoMatch[1]);
      const photoUrl = await bridge.getContactPhoto(jid);
      return sendJson(res, 200, { jid, photoUrl });
    }

    if (method === 'GET' && pathname === '/api/permissions') {
      const cfg = store.get();
      return sendJson(res, 200, {
        ownerConfigured: Boolean(cfg.identity?.ownerNumber),
        botAdmins: cfg.botAdmins,
        allowedGroups: cfg.settings.allowedGroups,
        groupsEnabled: cfg.settings.groups !== false,
        privateEnabled: cfg.settings.private !== false,
        users: db.listUserPermissions(),
        commands: db.listCommandPermissions(),
      });
    }

    if (method === 'PATCH' && pathname === '/api/permissions/access') {
      const body = await readJsonBody(req);
      const next = store.update(cfg => {
        if (typeof body.groups === 'boolean') cfg.settings.groups = body.groups;
        if (typeof body.private === 'boolean') cfg.settings.private = body.private;
      });
      db.recordAudit({ actor: session.username, action: 'update_global_access', target: 'settings', details: body, ip });
      return sendJson(res, 200, { groupsEnabled: next.settings.groups, privateEnabled: next.settings.private });
    }

    if (method === 'POST' && pathname === '/api/permissions/bot-admins') {
      const body = await readJsonBody(req);
      const num = String(body.number || '').replace(/\D/g, '');
      if (num.length < 8 || num.length > 15) return sendJson(res, 400, { error: 'Número inválido (8-15 dígitos).' });
      const next = store.update(cfg => { cfg.botAdmins = [...new Set([...cfg.botAdmins, num])]; });
      db.recordAudit({ actor: session.username, action: 'add_bot_admin', target: num, ip });
      return sendJson(res, 200, { botAdmins: next.botAdmins });
    }

    const removeAdminMatch = pathname.match(/^\/api\/permissions\/bot-admins\/([^/]+)$/);
    if (method === 'DELETE' && removeAdminMatch) {
      const num = decodeURIComponent(removeAdminMatch[1]).replace(/\D/g, '');
      const next = store.update(cfg => { cfg.botAdmins = cfg.botAdmins.filter(n => n !== num); });
      db.recordAudit({ actor: session.username, action: 'remove_bot_admin', target: num, ip });
      return sendJson(res, 200, { botAdmins: next.botAdmins });
    }

    if (method === 'POST' && pathname === '/api/permissions/allowed-groups') {
      const body = await readJsonBody(req);
      const jid = String(body.jid || '').trim();
      if (!validateGroupJid(jid)) return sendJson(res, 400, { error: 'JID de grupo inválido.' });
      const next = store.update(cfg => { cfg.settings.allowedGroups = [...new Set([...cfg.settings.allowedGroups, jid])]; });
      db.recordAudit({ actor: session.username, action: 'allow_group', target: jid, ip });
      return sendJson(res, 200, { allowedGroups: next.settings.allowedGroups });
    }

    const removeAllowedMatch = pathname.match(/^\/api\/permissions\/allowed-groups\/([^/]+)$/);
    if (method === 'DELETE' && removeAllowedMatch) {
      const jid = decodeURIComponent(removeAllowedMatch[1]);
      const next = store.update(cfg => { cfg.settings.allowedGroups = cfg.settings.allowedGroups.filter(id => id !== jid); });
      db.recordAudit({ actor: session.username, action: 'remove_allowed_group', target: jid, ip });
      return sendJson(res, 200, { allowedGroups: next.settings.allowedGroups });
    }

    const userPermMatch = pathname.match(/^\/api\/permissions\/users\/([^/]+)$/);
    if (method === 'PUT' && userPermMatch) {
      const userId = decodeURIComponent(userPermMatch[1]).trim();
      if (!userId || userId.length > 80) return sendJson(res, 400, { error: 'Identificador de usuario inválido.' });
      const body = await readJsonBody(req);
      const role = ['user', 'moderator', 'bot_admin'].includes(body.role) ? body.role : 'user';
      const blocked = Boolean(body.blocked);
      const permissions = body.permissions && typeof body.permissions === 'object' && !Array.isArray(body.permissions)
        ? body.permissions
        : {};
      const saved = db.setUserPermission(userId, { role, permissions, blocked });
      db.recordAudit({ actor: session.username, action: 'update_user_permission', target: userId, details: { role, blocked }, ip });
      return sendJson(res, 200, { item: saved });
    }

    if (method === 'PUT' && pathname === '/api/permissions/commands') {
      const body = await readJsonBody(req);
      const command = String(body.command || '').trim().toLowerCase();
      if (!command || command.length > 40) return sendJson(res, 400, { error: 'Comando inválido.' });
      const scopeJid = body.scopeJid && body.scopeJid !== '*' ? body.scopeJid : '*';
      if (scopeJid !== '*' && !validateGroupJid(scopeJid)) return sendJson(res, 400, { error: 'Alcance de grupo inválido.' });
      const allowed = body.allowed !== false;
      const allowedRoles = Array.isArray(body.allowedRoles) ? body.allowedRoles.map(String).slice(0, 10) : [];
      db.setCommandPermission(command, scopeJid, { allowed, allowedRoles });
      db.recordAudit({ actor: session.username, action: 'update_command_permission', target: `${command}@${scopeJid}`, details: { allowed, allowedRoles }, ip });
      return sendJson(res, 200, { items: db.listCommandPermissions() });
    }

    if (method === 'GET' && pathname === '/api/modules') {
      const cfg = store.get();
      return sendJson(res, 200, {
        modules: {
          stickers: true,
          utilities: true,
          purga: true,
          ...cfg.modules,
        },
        notifications: cfg.notificationCategories,
      });
    }

    const moduleMatch = pathname.match(/^\/api\/modules\/([a-z-]+)$/);
    if (method === 'PATCH' && moduleMatch) {
      const mod = moduleMatch[1];
      if (!['downloads', 'ai', 'hd', 'groups'].includes(mod)) {
        return sendJson(res, 400, { error: 'Solo se pueden activar/desactivar módulos configurables (downloads, ai, hd, groups).' });
      }
      const body = await readJsonBody(req);
      if (typeof body.enabled !== 'boolean') return sendJson(res, 400, { error: 'enabled debe ser booleano.' });
      const next = store.update(cfg => { cfg.modules[mod] = body.enabled; });
      db.recordAudit({ actor: session.username, action: 'toggle_module', target: mod, details: { enabled: body.enabled }, ip });
      return sendJson(res, 200, { modules: next.modules });
    }

    if (method === 'GET' && pathname === '/api/commands') {
      return sendJson(res, 200, {
        prefix: store.get().prefixes?.[0] || '#',
        items: bridge.getCommandsInventory(),
      });
    }

    const aliasMatch = pathname.match(/^\/api\/commands\/([^/]+)\/aliases$/);
    if (aliasMatch && (method === 'PUT' || method === 'DELETE')) {
      const target = decodeURIComponent(aliasMatch[1]);
      const plugin = registry.findPlugin(target);
      if (!plugin) return sendJson(res, 404, { error: `Comando "${target}" no encontrado.` });
      const key = commandPluginKey(plugin);
      const config = store.get();
      if (method === 'DELETE') {
        const next = { ...config, aliases: { ...config.aliases } };
        delete next.aliases[key];
        registry.assertConfig(next);
        store.save(next);
        registry.configure(next);
        db.recordAudit({ actor: session.username, action: 'reset_aliases', target: key, ip });
        return sendJson(res, 200, { key, aliases: [] });
      }
      const body = await readJsonBody(req);
      const alias = String(body.alias || '').trim().toLowerCase();
      if (!alias || /\s/.test(alias) || !/^[\p{L}\p{N}][\p{L}\p{N}+_-]*$/u.test(alias)) {
        return sendJson(res, 400, { error: 'El alias debe ser un nombre sin prefijo y sin espacios.' });
      }
      const current = config.aliases[key] || [];
      if (current.includes(alias)) return sendJson(res, 400, { error: `El alias ${alias} ya existe.` });
      const next = { ...config, aliases: { ...config.aliases, [key]: [...current, alias] } };
      try {
        registry.assertConfig(next);
      } catch (err) {
        return sendJson(res, 409, { error: err.message });
      }
      store.save(next);
      registry.configure(next);
      db.recordAudit({ actor: session.username, action: 'add_alias', target: key, details: { alias }, ip });
      return sendJson(res, 200, { key, aliases: next.aliases[key] });
    }

    const notifCatMatch = pathname.match(/^\/api\/notifications\/categories\/([a-z]+)$/);
    if (method === 'PATCH' && notifCatMatch) {
      const category = notifCatMatch[1];
      if (!CATEGORIES.includes(category)) return sendJson(res, 400, { error: 'Categoría de notificación inválida.' });
      const body = await readJsonBody(req);
      if (typeof body.enabled !== 'boolean') return sendJson(res, 400, { error: 'enabled debe ser booleano.' });
      const next = store.update(cfg => { cfg.notificationCategories[category] = body.enabled; });
      db.recordAudit({ actor: session.username, action: 'toggle_notification_category', target: category, details: { enabled: body.enabled }, ip });
      return sendJson(res, 200, { notifications: next.notificationCategories });
    }

    if (method === 'GET' && pathname === '/api/downloads') {
      const platform = url.searchParams.get('platform') || '';
      const status = url.searchParams.get('status') || '';
      const search = url.searchParams.get('search') || '';
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      return sendJson(res, 200, {
        ...db.listDownloads({ platform, status, search, limit, offset }),
        tempStats: getTempStats(),
        tempMaxAgeHours: Number(db.getSetting('tempMaxAgeHours')) || 2,
      });
    }

    if (method === 'POST' && pathname === '/api/downloads/cleanup') {
      const body = await readJsonBody(req);
      const hours = body.maxAgeHours !== undefined ? Number(body.maxAgeHours) : (Number(db.getSetting('tempMaxAgeHours')) || 2);
      if (!Number.isFinite(hours) || hours < 0 || hours > 72) {
        return sendJson(res, 400, { error: 'maxAgeHours debe estar entre 0 y 72.' });
      }
      const removed = runCleanup({ maxAgeMs: hours * 60 * 60 * 1000 });
      db.recordAudit({ actor: session.username, action: 'temp_cleanup', target: 'temp/', details: { hours, ...removed }, ip });
      return sendJson(res, 200, { removed, tempStats: getTempStats() });
    }

    if (method === 'GET' && pathname === '/api/providers') {
      return sendJson(res, 200, {
        ...providers.getState(),
        tempStats: getTempStats(),
        tempMaxAgeHours: Number(db.getSetting('tempMaxAgeHours')) || 2,
      });
    }

    if (method === 'PATCH' && pathname === '/api/providers') {
      const body = await readJsonBody(req);
      try {
        const next = providers.updateConfig(body);
        const safeDetails = {
          aiProvider: body.aiProvider,
          downloadProvider: body.downloadProvider,
          groqModel: body.groqModel,
          hasNewGroqKey: Boolean(body.groqApiKey),
          hasNewWakafyKey: Boolean(body.wakafyApiKey),
          hasNewOpenaiKey: Boolean(body.openaiApiKey),
        };
        db.recordAudit({ actor: session.username, action: 'update_providers', target: '.env/integration', details: safeDetails, ip });
        return sendJson(res, 200, next);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (method === 'GET' && pathname === '/api/providers/groq/models') {
      try {
        const models = await providers.fetchGroqModels();
        return sendJson(res, 200, models);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (method === 'POST' && pathname === '/api/providers/test') {
      const body = await readJsonBody(req);
      try {
        const result = await providers.testConnection(String(body.provider || '').toLowerCase());
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (method === 'GET' && pathname === '/api/errors') {
      const level = url.searchParams.get('level') || '';
      const moduleName = url.searchParams.get('module') || '';
      const groupJid = url.searchParams.get('groupJid') || '';
      const errorType = url.searchParams.get('errorType') || '';
      const status = url.searchParams.get('status') || '';
      const since = Number(url.searchParams.get('since')) || 0;
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      return sendJson(res, 200, errorCenter.list({ level, module: moduleName, groupJid, errorType, status, since, limit, offset }));
    }

    if (method === 'GET' && pathname === '/api/errors/export') {
      return sendJson(res, 200, errorCenter.exportReport());
    }

    if (method === 'POST' && pathname === '/api/errors/prune') {
      db.pruneOldRecords();
      db.recordAudit({ actor: session.username, action: 'prune_records', target: 'control-center.sqlite', ip });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/logs/recent') {
      const file = url.searchParams.get('file') === 'error' ? 'error' : 'combined';
      const level = url.searchParams.get('level') || '';
      const search = url.searchParams.get('search') || '';
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      return sendJson(res, 200, errorCenter.readRecentLogs({ file, level, search, limit }));
    }

    if (method === 'GET' && pathname === '/api/diagnostics') {
      const status = bridge.getStatus();
      return sendJson(res, 200, {
        findings: errorCenter.runDiagnostics({
          whatsappConnected: status.whatsapp.connected,
          telemetrySnapshot: status.telemetry,
        }),
      });
    }

    const errorMatch = pathname.match(/^\/api\/errors\/([^/]+)$/);
    if (method === 'PATCH' && errorMatch) {
      const body = await readJsonBody(req);
      const updated = errorCenter.updateStatus(decodeURIComponent(errorMatch[1]), body.status);
      if (!updated) return sendJson(res, 404, { error: 'Error no encontrado.' });
      db.recordAudit({ actor: session.username, action: 'update_error_status', target: updated.id, details: { status: body.status }, ip });
      return sendJson(res, 200, { item: updated });
    }

    if (method === 'GET' && pathname === '/api/audit') {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      return sendJson(res, 200, { items: db.listAudit({ limit }) });
    }

    if (method === 'GET' && pathname === '/api/purga') {
      return sendJson(res, 200, bridge.getPurgaSummary());
    }

    const purgaActionMatch = pathname.match(/^\/api\/purga\/(link|start|notice|exclude|finish|cancel)$/);
    if (method === 'POST' && purgaActionMatch) {
      const action = purgaActionMatch[1];
      const body = await readJsonBody(req);
      if (action === 'link') {
        if (!['principal', 'admin'].includes(body.role) || !validateGroupJid(body.jid)) {
          return sendJson(res, 400, { error: 'Especifica role (principal|admin) y un JID de grupo válido.' });
        }
      }
      if (action === 'exclude' && (!body.jid || typeof body.jid !== 'string')) {
        return sendJson(res, 400, { error: 'Especifica el JID del participante a excluir.' });
      }
      try {
        const result = await bridge.runPurgaAction(action, body);
        db.recordAudit({ actor: session.username, action: `purga_${action}`, target: body.jid || body.role || 'event', ip });
        return sendJson(res, 200, { ok: true, result, summary: bridge.getPurgaSummary() });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (method === 'GET' && pathname === '/api/wakaru') {
      return sendJson(res, 200, bridge.getWakaruReport());
    }

    if (method === 'PATCH' && pathname === '/api/settings/prefix') {
      const body = await readJsonBody(req);
      const prefix = String(body.prefix || '').trim();
      if (!/^[^\p{L}\p{N}\s]{1,4}$/u.test(prefix)) {
        return sendJson(res, 400, { error: 'El prefijo global debe tener entre 1 y 4 signos de puntuación.' });
      }
      const cfg = store.get();
      const next = { ...cfg, prefixes: [prefix] };
      try {
        registry.assertConfig(next);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      store.save(next);
      registry.configure(next);
      db.recordAudit({ actor: session.username, action: 'update_global_prefix', target: prefix, ip });
      return sendJson(res, 200, { prefix });
    }

    if (method === 'GET' && pathname === '/api/config/export') {
      const bundle = exportConfig({ db, store });
      db.recordAudit({ actor: session.username, action: 'export_config', target: 'bundle', ip });
      return sendJson(res, 200, bundle);
    }

    if (method === 'POST' && pathname === '/api/config/import') {
      const body = await readJsonBody(req, { maxBytes: 512 * 1024 });
      const result = importConfig({ bundle: body, db, store, registry });
      db.recordAudit({ actor: session.username, action: 'import_config', target: 'bundle', details: result.applied, ip });
      return sendJson(res, 200, result);
    }

    if (method === 'GET' && pathname === '/api/settings') {
      const panel = db.getAllSettings();
      const cfg = store.get();
      return sendJson(res, 200, {
        panel,
        bot: {
          prefix: cfg.prefixes?.[0] || '#',
          providers: cfg.providers,
          settings: cfg.settings,
          notificationCategories: cfg.notificationCategories,
        },
        lanAddresses: panel.lanEnabled ? bridge.localNetworkAddresses(panel.port) : [],
      });
    }

    if (method === 'PATCH' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const patch = {};
      if (body.port !== undefined) {
        if (!validatePort(body.port)) return sendJson(res, 400, { error: 'Puerto inválido (1024-65535).' });
        patch.port = Number(body.port);
      }
      if (body.lanEnabled !== undefined) {
        if (typeof body.lanEnabled !== 'boolean') return sendJson(res, 400, { error: 'lanEnabled debe ser booleano.' });
        if (body.lanEnabled && session.mustChange) {
          return sendJson(res, 400, { error: 'Cambia primero la contraseña inicial antes de habilitar el acceso LAN.' });
        }
        patch.lanEnabled = body.lanEnabled;
        patch.host = body.lanEnabled ? '0.0.0.0' : '127.0.0.1';
      }
      for (const daysKey of ['errorRetentionDays', 'perfRetentionDays', 'downloadRetentionDays']) {
        if (body[daysKey] !== undefined) {
          const val = Number(body[daysKey]);
          if (!Number.isInteger(val) || val < 1 || val > 365) return sendJson(res, 400, { error: `${daysKey} debe estar entre 1 y 365 días.` });
          patch[daysKey] = val;
        }
      }
      if (body.tempMaxAgeHours !== undefined) {
        const val = Number(body.tempMaxAgeHours);
        if (!Number.isFinite(val) || val < 0.5 || val > 72) return sendJson(res, 400, { error: 'tempMaxAgeHours inválido (0.5-72).' });
        patch.tempMaxAgeHours = val;
      }
      const nextPanel = db.setSettings(patch);
      db.recordAudit({ actor: session.username, action: 'update_panel_settings', target: 'cc_settings', details: patch, ip });
      return sendJson(res, 200, {
        panel: nextPanel,
        restartRequired: patch.port !== undefined || patch.lanEnabled !== undefined,
        lanAddresses: nextPanel.lanEnabled ? bridge.localNetworkAddresses(nextPanel.port) : [],
      });
    }

    return sendJson(res, 404, { error: 'Ruta de API no encontrada.' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      let url;
      try {
        url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      } catch {
        return sendJson(res, 400, { error: 'Cabecera Host o URL inválida.' });
      }
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(req, res, url);
      }
      if (req.method === 'GET' && STATIC_FILES.has(url.pathname)) {
        return sendStatic(res, STATIC_FILES.get(url.pathname));
      }
      return sendJson(res, 404, { error: 'Recurso no encontrado.' });
    } catch (error) {
      if (error instanceof HttpInputError) {
        return sendJson(res, error.status, { error: error.message });
      }
      errorCenter?.capture?.({
        level: 'error',
        module: 'web-server',
        errorType: error?.name || 'HttpError',
        message: error?.message || 'Error interno en servidor web',
        stack: error?.stack || null,
      });
      return sendJson(res, 500, { error: 'Error interno del servidor.' });
    }
  });

  server.on('upgrade', (req, socket) => {
    wsHub.handleUpgrade(req, socket);
  });

  async function start() {
    const settings = db.getAllSettings();
    const listenHost = host !== undefined ? host : (settings.lanEnabled ? '0.0.0.0' : '127.0.0.1');
    const listenPort = port !== undefined ? port : (Number(process.env.SHADOW_PANEL_PORT) || settings.port || 3737);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenPort, listenHost, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    return {
      host: addr?.address || listenHost,
      port: addr?.port || listenPort,
    };
  }

  async function stop() {
    for (const unsub of unsubs) {
      try { unsub(); } catch {}
    }
    unsubs.length = 0;
    wsHub.closeAll();
    await new Promise(resolve => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
  }

  return { server, wsHub, start, stop };
}

module.exports = { createControlCenterServer };
