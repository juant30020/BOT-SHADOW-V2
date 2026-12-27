'use strict';

// Rutas de las secciones nuevas del panel. server.js ya comprobó origen, sesión y CSRF.
const fs = require('fs');
const path = require('path');
const { HttpInputError, readJsonBody, validateGroupJid } = require('./security');
const { qrPath } = require('./qr');
const { isOwner } = require('../config/owner');
const { STICKER_SECONDS } = require('../config/settings');
const { DATA_DIR, GROUPS_DIR, PANEL_DB_FILE, PURGA_DB_FILE, SOUL_FILE, GROUP_MEMORY_FILE, BACKUPS_DIR, LOG_DIR } = require('../config/paths');
const { groupDataStore } = require('../services/groupDataStore');
const { identity } = require('../services/identity');
const { aiQuota } = require('../services/aiQuota');
const { aiHealth, askAIDetailed, fallbackProviders, resetAiCircuit } = require('../services/aiProvider');
const { pluginHealth } = require('../core/pluginCatalog');
const { persistenceStats, writeFileAtomicSync } = require('../utils/persistence');

const DOCUMENTS = { soul: SOUL_FILE, memory: GROUP_MEMORY_FILE };
const MAX_DOCUMENT = 60_000;
const fail = (message, status = 400) => { throw new HttpInputError(message, status); };

function createRoutes({ db, auth, bridge, providers, store, backups, tunnel, wsHub, listening }) {
  const audit = (ctx, action, target, details) => db.recordAudit({ actor: ctx.session.username, action, target, details, ip: ctx.ip });

  /** Las acciones que exponen, desvinculan o apagan SHADOW piden la contraseña otra vez. */
  function requirePassword(ctx, body) {
    const result = auth.confirmPassword(ctx.session, String(body.password || ''), ctx.ip);
    if (!result.ok) fail(result.error, result.status);
  }

  const person = jid => {
    const found = identity.find(jid);
    return { jid, name: bridge.personName(jid), phone: found?.phone || null };
  };

  function groupParam(value) {
    const jid = String(value || '');
    if (!validateGroupJid(jid)) fail('Grupo no válido.');
    return jid;
  }

  async function moderationGroups() {
    const known = (await bridge.listGroups()).filter(group => group.member !== false && groupDataStore.hasData(group.jid));
    return Promise.all(known.map(async group => {
      const [summary, rules, warnings, open, closed] = await Promise.all([
        groupDataStore.moderationSummary(group.jid, Date.now() - 7 * 86_400_000),
        groupDataStore.listModerationRules(group.jid),
        groupDataStore.listWarnings(group.jid),
        groupDataStore.listReports(group.jid, { limit: 100 }),
        groupDataStore.listReports(group.jid, { statuses: ['resolved'], limit: 30 }),
      ]);
      const report = item => ({ id: item.id, status: item.status, reason: item.reason, createdAt: item.created_at, target: person(item.target_jid), reporter: person(item.reporter_jid) });
      return {
        jid: group.jid, name: group.name, summary,
        rules: rules.map(rule => ({
          id: rule.id, type: rule.type, scope: rule.scope, reason: rule.reason, source: rule.source, byOwner: Boolean(rule.actor_owner),
          createdAt: rule.created_at, expiresAt: rule.expires_at, target: person(rule.target_jid), actor: person(rule.actor_jid),
        })),
        warnings: warnings.map(item => ({ id: item.id, reason: item.reason, message: item.message, createdAt: item.created_at, target: person(item.target_jid), actor: person(item.actor_jid) })),
        reports: open.map(report), resolved: closed.map(report),
      };
    }));
  }

  async function databaseFiles() {
    const groupNames = new Map();
    for (const group of await bridge.listGroups()) groupNames.set(path.basename(groupDataStore.fileFor(group.jid)), group.name);
    const list = [
      { id: 'panel', label: 'Control Center', file: PANEL_DB_FILE },
      { id: 'purga', label: 'LA PURGA', file: PURGA_DB_FILE },
      ...['identities.json', 'ai-memory.json', 'ai-usage.json', 'notifications.json'].map(name => ({
        id: name, file: path.join(DATA_DIR, name),
        label: { 'identities.json': 'Personas y nombres', 'ai-memory.json': 'Memoria de la IA', 'ai-usage.json': 'Uso de la IA', 'notifications.json': 'Notificaciones' }[name],
      })),
      ...(await fs.promises.readdir(GROUPS_DIR).catch(() => [])).filter(name => name.endsWith('.sqlite'))
        .map(name => ({ id: name, label: groupNames.get(name) || 'Grupo sin identificar', file: path.join(GROUPS_DIR, name), group: true })),
    ];
    return (await Promise.all(list.map(async item => {
      const [stat, copy] = await Promise.all([item.file, `${item.file}.bak`].map(file => fs.promises.stat(file).catch(() => null)));
      return stat && { ...item, bytes: stat.size, savedAt: stat.mtimeMs, backupAt: copy?.mtimeMs || null };
    }))).filter(Boolean);
  }

  async function verifyDatabase(file) {
    const data = await fs.promises.readFile(file);
    if (file.endsWith('.json')) { JSON.parse(data.toString('utf8')); return { ok: true, tables: [] }; }
    const SQL = await require('sql.js/dist/sql-wasm-inline.js')();
    // Se abre una copia en memoria: comprobar nunca modifica el archivo.
    const copy = new SQL.Database(data);
    try {
      const result = copy.exec('PRAGMA integrity_check')[0].values[0][0];
      const tables = (copy.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")[0]?.values || [])
        .map(([name]) => ({ name, rows: copy.exec(`SELECT COUNT(*) FROM "${name.replace(/"/g, '""')}"`)[0].values[0][0] }));
      return { ok: result === 'ok', detail: result, tables };
    } finally { copy.close(); }
  }

  const tunnelState = () => ({ ...tunnel.status(), qr: tunnel.status().url ? qrPath(tunnel.status().url) : null, enabled: Boolean(db.getSetting('tunnelEnabled')), blocker: auth.remoteBlocker() });

  const routes = {
    'GET /api/whatsapp': () => {
      const { qr, ...connection } = bridge.connection();
      return { connection: { ...connection, phoneNumber: bridge.getStatus().whatsapp.phoneNumber }, qr: qr ? qrPath(qr) : null };
    },
    'POST /api/whatsapp/reconnect': async ctx => {
      const result = await bridge.control('reconnect');
      audit(ctx, 'whatsapp_reconnect', 'whatsapp');
      return result;
    },
    'POST /api/whatsapp/pair': async (ctx, body) => {
      const result = await bridge.control('requestPairing', body.number);
      audit(ctx, 'whatsapp_pair', 'whatsapp');
      return { ok: true, pairing: result.code };
    },
    'POST /api/whatsapp/relink': (ctx, body) => {
      requirePassword(ctx, body);
      audit(ctx, 'whatsapp_relink', 'whatsapp');
      setTimeout(() => bridge.control('relink'), 400);
      return { ok: true, message: 'La sesión actual se guarda en backups/ y SHADOW se reinicia para mostrar un QR nuevo.' };
    },
    'POST /api/system/restart': ctx => {
      bridge.assertControl('restart');
      audit(ctx, 'system_restart', 'shadow');
      setTimeout(() => bridge.control('restart'), 400);
      return { ok: true, message: 'SHADOW se está reiniciando.' };
    },
    'POST /api/system/stop': (ctx, body) => {
      bridge.assertControl('stop');
      requirePassword(ctx, body);
      audit(ctx, 'system_stop', 'shadow');
      setTimeout(() => bridge.control('stop'), 400);
      return { ok: true, message: 'SHADOW se está deteniendo. Para encenderlo otra vez usa el menú del equipo.' };
    },

    'GET /api/group-members': async ctx => ({ items: await bridge.listMembers(groupParam(ctx.query.get('group'))) }),
    'GET /api/moderation': async () => ({ groups: await moderationGroups() }),
    'POST /api/moderation/silence': async (ctx, body) => {
      const jid = groupParam(body.group);
      const target = String(body.target || '');
      const known = identity.idsOf(target);
      if (!known.length) fail('Elige a una persona del grupo.');
      if (known.some(isOwner)) fail('No se puede silenciar al propietario.');
      const minutes = Number(body.minutes) || 0;
      if (minutes < 0 || minutes > 43_200) fail('La duración debe estar entre 1 minuto y 30 días.');
      await groupDataStore.addModerationRule(jid, {
        targetJid: target, type: 'silence', reason: String(body.reason || 'Desde el panel').slice(0, 300),
        actorJid: 'panel', actorOwner: true, source: 'panel', expiresAt: minutes ? Date.now() + minutes * 60_000 : null,
      });
      audit(ctx, 'moderation_silence', target, { group: jid, minutes });
      return { ok: true };
    },
    'POST /api/moderation/revoke': async (ctx, body) => {
      const jid = groupParam(body.group);
      const rule = (await groupDataStore.listModerationRules(jid, { limit: 1000 })).find(item => item.id === Number(body.id));
      if (!rule) fail('Esa sanción ya no está activa.', 404);
      const result = await groupDataStore.revokeModerationRules(jid, [rule.target_jid], rule.type, { owner: true, revokedBy: 'panel', scopes: [rule.scope] });
      audit(ctx, 'moderation_revoke', rule.target_jid, { group: jid, type: rule.type });
      return { ok: true, ...result };
    },
    'POST /api/moderation/report': async (ctx, body) => {
      const jid = groupParam(body.group);
      const report = (await groupDataStore.listReports(jid, { limit: 100 })).find(item => item.id === body.id);
      if (!report) fail('Esa denuncia ya estaba resuelta.', 404);
      const action = body.action === 'dismiss' ? 'descartada-panel' : 'atendida-panel';
      await groupDataStore.resolveReport(jid, report.id, action);
      if (body.action === 'dismiss' && report.status === 'auto-silenced') {
        await groupDataStore.revokeModerationRules(jid, [report.target_jid], 'silence', { owner: true, revokedBy: 'panel' });
      }
      audit(ctx, 'report_resolve', report.target_jid, { group: jid, action });
      return { ok: true };
    },

    'GET /api/plugins': () => ({ items: pluginHealth(), modules: store.get().modules }),

    'GET /api/ai': async () => {
      const cfg = store.get();
      const read = file => fs.promises.readFile(file, 'utf8').catch(() => '');
      return {
        usage: aiQuota.summary(), health: aiHealth(), order: [cfg.providers.ai, ...fallbackProviders(cfg.providers.ai, process.env)],
        documents: { soul: await read(SOUL_FILE), memory: await read(GROUP_MEMORY_FILE) },
      };
    },
    'POST /api/ai/ask': async (ctx, body) => {
      const prompt = String(body.prompt || '').trim().slice(0, 2000);
      if (!prompt) fail('Escribe un mensaje de prueba.');
      const startedAt = Date.now();
      try {
        const answer = await askAIDetailed([{ role: 'user', content: prompt }], { env: { ...process.env, AI_PROVIDER: store.get().providers.ai } });
        aiQuota.record('panel', answer.tokens);
        return { ok: true, answer: answer.text, provider: answer.provider, model: answer.model, fallback: answer.fallback, tokens: answer.tokens, latencyMs: Date.now() - startedAt };
      } catch (error) {
        return { ok: false, error: error.userMsg || 'La IA no respondió.', kind: error.kind || 'other', latencyMs: Date.now() - startedAt };
      }
    },
    'POST /api/ai/resume': ctx => { resetAiCircuit(); audit(ctx, 'ai_resume', 'ai'); return { ok: true }; },
    'PUT /api/ai/document': async (ctx, body) => {
      const file = DOCUMENTS[body.name];
      if (!file || typeof body.text !== 'string') fail('Documento no válido.');
      if (body.text.length > MAX_DOCUMENT) fail('El texto es demasiado largo.');
      if (fs.existsSync(file)) {
        const copy = path.join(BACKUPS_DIR, 'documentos', `${body.name}-${Date.now()}.md`);
        await fs.promises.mkdir(path.dirname(copy), { recursive: true });
        await fs.promises.copyFile(file, copy);
      }
      writeFileAtomicSync(file, body.text);
      audit(ctx, 'ai_document', body.name);
      return { ok: true };
    },

    'GET /api/databases': async () => ({ items: (await databaseFiles()).map(({ file, ...item }) => item), saving: persistenceStats() }),
    'POST /api/databases/verify': async (ctx, body) => {
      const files = (await databaseFiles()).filter(item => !body.id || item.id === body.id);
      const results = [];
      for (const { id, label, file } of files) {
        try { results.push({ id, label, ...await verifyDatabase(file) }); } catch (error) { results.push({ id, label, ok: false, detail: error.message, tables: [] }); }
      }
      return { ok: results.every(item => item.ok), results };
    },

    'GET /api/backups': async () => ({ items: await backups.list(), auto: db.getSetting('autoBackup') !== false, keep: Number(db.getSetting('backupKeep')) || 5 }),
    'POST /api/backups': async ctx => {
      const result = await backups.create();
      audit(ctx, 'backup_create', result.name, { files: result.files });
      return { ok: true, ...result };
    },
    'POST /api/backups/verify': async (ctx, body) => backups.verify(body.name),
    'POST /api/backups/delete': async (ctx, body) => {
      await backups.remove(body.name);
      audit(ctx, 'backup_delete', body.name);
      return { ok: true };
    },

    'GET /api/security': ctx => ({
      sessions: auth.listSessions(ctx.session.id), totp: { enabled: auth.totpEnabled(), recoveryLeft: auth.recoveryCodesLeft() },
      tunnel: tunnelState(), remote: ctx.remote, https: ctx.secure,
      lan: { enabled: Boolean(db.getSetting('lanEnabled')), encrypted: listening()?.protocol === 'https', addresses: db.getSetting('lanEnabled') ? bridge.localNetworkAddresses(listening()?.port, listening()?.protocol) : [] },
      failedLogins: db.all("SELECT ip, created_at AS at FROM cc_audit_log WHERE action='login_failed' ORDER BY created_at DESC LIMIT 10"),
    }),
    'POST /api/security/session/revoke': (ctx, body) => {
      if (body.id === ctx.session.id) fail('Para cerrar esta sesión usa Salir.');
      db.revokeSession(String(body.id || ''));
      wsHub.closeBySession(body.id);
      audit(ctx, 'session_revoke', String(body.id || '').slice(0, 40));
      return { ok: true };
    },
    'POST /api/security/2fa/begin': (ctx, body) => {
      requirePassword(ctx, body);
      const setup = auth.beginTotp();
      return { ok: true, qr: qrPath(setup.url), manual: setup.secret.match(/.{1,4}/g).join(' ') };
    },
    'POST /api/security/2fa/confirm': (ctx, body) => {
      const result = auth.confirmTotp(body.code);
      if (!result.ok) fail(result.error);
      audit(ctx, 'totp_enabled', 'cc_auth');
      return { ok: true, recovery: result.codes };
    },
    'POST /api/security/2fa/disable': (ctx, body) => {
      requirePassword(ctx, body);
      auth.disableTotp();
      audit(ctx, 'totp_disabled', 'cc_auth');
      return { ok: true };
    },

    'GET /api/tunnel': async () => { await tunnel.detect(); return tunnelState(); },
    'POST /api/tunnel/start': async (ctx, body) => {
      requirePassword(ctx, body);
      const blocker = auth.remoteBlocker();
      if (blocker) fail(blocker);
      const local = listening();
      try { await tunnel.start({ port: local.port, protocol: local.protocol }); } catch (error) { fail(error.message); }
      db.setSetting('tunnelEnabled', true);
      audit(ctx, 'tunnel_start', 'cloudflare');
      return tunnelState();
    },
    'POST /api/tunnel/stop': ctx => {
      db.setSetting('tunnelEnabled', false);
      tunnel.stop();
      audit(ctx, 'tunnel_stop', 'cloudflare');
      return tunnelState();
    },
    'PUT /api/tunnel': (ctx, body) => {
      requirePassword(ctx, body);
      try { providers.updateTunnel({ token: body.tunnelToken, publicUrl: body.publicUrl }); } catch (error) { fail(error.message); }
      audit(ctx, 'tunnel_config', 'cloudflare', { publicUrl: body.publicUrl });
      return tunnelState();
    },

    'PATCH /api/settings/bot': (ctx, body) => {
      const text = (value, max) => (value === null || value === '' ? null : String(value).trim().slice(0, max));
      const next = store.update(cfg => {
        for (const key of ['groups', 'private', 'rateLimit', 'longForAll']) {
          if (body[key] === undefined) continue;
          if (typeof body[key] !== 'boolean') fail(`${key} debe ser verdadero o falso.`);
          cfg.settings[key] = body[key];
        }
        if (body.stickerSeconds !== undefined) {
          const seconds = Number(body.stickerSeconds);
          if (!Number.isInteger(seconds) || seconds < STICKER_SECONDS.min || seconds > STICKER_SECONDS.max) fail(`Los stickers deben durar entre ${STICKER_SECONDS.min} y ${STICKER_SECONDS.max} segundos.`);
          cfg.settings.stickerSeconds = seconds;
        }
        if (body.packName !== undefined) cfg.settings.packName = text(body.packName, 60);
        if (body.packAuthor !== undefined) cfg.settings.packAuthor = text(body.packAuthor, 60);
        if (body.name !== undefined) cfg.identity.name = text(body.name, 30) || 'SHADOW';
        if (body.alterEgo !== undefined) cfg.identity.alterEgo = text(body.alterEgo, 30) || 'LA PURGA';
      }, { source: 'panel' });
      audit(ctx, 'update_bot_settings', 'integration', body);
      return { settings: next.settings, identity: { name: next.identity.name, alterEgo: next.identity.alterEgo } };
    },
    // Quita los ajustes de un grupo del que el bot salió. Su historial de moderación se conserva.
    'POST /api/group-forget': async (ctx, body) => {
      const jid = groupParam(body.jid);
      const group = (await bridge.listGroups()).find(item => item.jid === jid);
      if (!group) fail('Ese grupo ya no figura en SHADOW.', 404);
      if (group.member !== false) fail(group.member ? 'El bot sigue en ese grupo.' : 'Conecta WhatsApp para comprobar que el bot ya no está en ese grupo.', 409);
      const { allowedGroups } = store.get().settings;
      if (allowedGroups.length === 1 && allowedGroups[0] === jid) fail('Es el único grupo autorizado: si lo quitas, el bot respondería en todos. Autoriza antes otro grupo.', 409);
      store.update(cfg => {
        cfg.settings.allowedGroups = cfg.settings.allowedGroups.filter(id => id !== jid);
        for (const role of Object.keys(cfg.groups || {})) if (cfg.groups[role] === jid) cfg.groups[role] = null;
        delete cfg.policies?.[jid];
        delete cfg.groupFeatures?.[jid];
      }, { source: 'panel' });
      db.deleteGroupOverride(jid);
      audit(ctx, 'forget_group', jid);
      return { ok: true };
    },
    'PATCH /api/settings/roles': (ctx, body) => {
      const jid = groupParam(body.jid);
      if (!['normal', 'primary', 'admin', 'purga'].includes(body.role)) fail('Función de grupo no válida.');
      const current = store.get().groups;
      if ((body.role === 'normal' ? !Object.values(current).includes(jid) : current[body.role] === jid)) return { groups: current };
      const next = store.update(cfg => {
        for (const role of Object.keys(cfg.groups)) if (cfg.groups[role] === jid) cfg.groups[role] = null;
        if (body.role !== 'normal') cfg.groups[body.role] = jid;
      }, { source: 'panel' });
      audit(ctx, 'group_role', jid, { role: body.role });
      return { groups: next.groups };
    },
    'PATCH /api/settings/alerts': (ctx, body) => {
      const ranges = { p95LatencyMs: [100, 60_000], cpuPercent: [10, 100], ramPercent: [10, 100], eventLoopLagMs: [20, 5000], queueBacklog: [1, 500], repeatedErrorCount: [2, 1000] };
      const alerts = { ...db.getSetting('alerts') };
      for (const [key, [min, max]] of Object.entries(ranges)) {
        if (body[key] === undefined) continue;
        const value = Number(body[key]);
        if (!Number.isFinite(value) || value < min || value > max) fail(`${key} debe estar entre ${min} y ${max}.`);
        alerts[key] = value;
      }
      db.setSetting('alerts', alerts);
      audit(ctx, 'update_alerts', 'cc_settings', alerts);
      return { alerts };
    },
    'GET /api/system': async () => {
      const size = async dir => {
        let total = 0;
        for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          if (entry.isFile()) total += (await fs.promises.stat(path.join(dir, entry.name)).catch(() => ({ size: 0 }))).size;
        }
        return total;
      };
      return { logsBytes: await size(LOG_DIR), platform: process.platform, arch: process.arch, node: process.version, pid: process.pid, identities: identity.stats() };
    },
  };

  /** true si la ruta existía y ya se respondió. */
  return async function handle(req, ctx, send) {
    const route = routes[`${ctx.method} ${ctx.pathname}`];
    if (!route) return false;
    const body = ctx.method === 'GET' ? {} : await readJsonBody(req);
    const result = await route(ctx, body);
    // El emparejamiento, el alta del segundo factor y sus códigos solo los ve quien los acaba de pedir.
    // Los documentos van literales: si se ocultara algo, al guardar se perdería el original.
    const raw = `${ctx.method} ${ctx.pathname}` === 'GET /api/ai' ? { documents: result.documents } : ['/api/security/2fa/begin', '/api/security/2fa/confirm', '/api/whatsapp/pair'].includes(ctx.pathname) ? result : null;
    send(200, result, raw);
    return true;
  };
}

module.exports = { createRoutes };
