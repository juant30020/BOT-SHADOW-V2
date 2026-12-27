'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { PANEL_DB_FILE } = require('../config/paths');
const { DeferredSaver, openDatabaseFile } = require('../utils/persistence');

const DEFAULT_DB_FILE = PANEL_DB_FILE;

const DEFAULT_PANEL_SETTINGS = Object.freeze({
  port: 3737,
  host: '127.0.0.1',
  lanEnabled: false,
  language: 'es',
  timezone: 'America/Bogota',
  errorRetentionDays: 30,
  perfRetentionDays: 14,
  downloadRetentionDays: 30,
  tempMaxAgeHours: 2,
  tunnelEnabled: false,
  autoBackup: true,
  backupKeep: 5,
  maxErrorsStored: 5000,
  maxPerfSamples: 20000,
  alerts: {
    p95LatencyMs: 2500,
    cpuPercent: 85,
    ramPercent: 85,
    eventLoopLagMs: 120,
    queueBacklog: 15,
    repeatedErrorCount: 5,
  },
});

let sqlPromise;

function loadSql() {
  if (!sqlPromise) sqlPromise = require('sql.js/dist/sql-wasm-inline.js')();
  return sqlPromise;
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

const MIGRATIONS = [
  {
    version: 1,
    name: 'initial_control_center_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS cc_auth (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        must_change INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cc_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        username TEXT NOT NULL,
        ip TEXT NOT NULL,
        user_agent TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_cc_sessions_token_hash ON cc_sessions(token_hash);
      CREATE INDEX IF NOT EXISTS idx_cc_sessions_expires ON cc_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS cc_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cc_group_overrides (
        jid TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cc_user_permissions (
        user_id TEXT PRIMARY KEY,
        role TEXT NOT NULL DEFAULT 'user',
        permissions_json TEXT NOT NULL,
        blocked INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cc_command_permissions (
        command TEXT NOT NULL,
        scope_jid TEXT NOT NULL DEFAULT '*',
        allowed INTEGER NOT NULL DEFAULT 1,
        allowed_roles_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (command, scope_jid)
      );

      CREATE TABLE IF NOT EXISTS cc_contacts (
        jid TEXT PRIMARY KEY,
        phone TEXT,
        lid TEXT,
        name TEXT,
        last_seen_at INTEGER NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        command_count INTEGER NOT NULL DEFAULT 0,
        groups_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cc_contacts_last_seen ON cc_contacts(last_seen_at DESC);

      CREATE TABLE IF NOT EXISTS cc_downloads (
        id TEXT PRIMARY KEY,
        chat_id TEXT,
        sender_id TEXT,
        platform TEXT NOT NULL,
        command TEXT NOT NULL,
        query_or_url TEXT NOT NULL,
        title TEXT,
        artist TEXT,
        duration_sec REAL,
        size_bytes INTEGER,
        status TEXT NOT NULL,
        error_message TEXT,
        latency_ms REAL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cc_downloads_created ON cc_downloads(created_at DESC);

      CREATE TABLE IF NOT EXISTS cc_errors (
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL UNIQUE,
        correlation_id TEXT NOT NULL,
        level TEXT NOT NULL,
        module TEXT NOT NULL,
        group_jid TEXT,
        error_type TEXT NOT NULL,
        message TEXT NOT NULL,
        stack TEXT,
        context_json TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'open',
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_cc_errors_last_seen ON cc_errors(last_seen_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cc_errors_status ON cc_errors(status);

      CREATE TABLE IF NOT EXISTS cc_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        details_json TEXT NOT NULL,
        ip TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cc_audit_created ON cc_audit_log(created_at DESC);

      CREATE TABLE IF NOT EXISTS cc_perf_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        module TEXT,
        provider TEXT,
        group_jid TEXT,
        duration_ms REAL NOT NULL,
        ok INTEGER NOT NULL DEFAULT 1,
        meta_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cc_perf_created ON cc_perf_samples(created_at DESC);

      CREATE TABLE IF NOT EXISTS cc_alerts (
        id TEXT PRIMARY KEY,
        rule TEXT NOT NULL,
        severity TEXT NOT NULL,
        message TEXT NOT NULL,
        value REAL,
        threshold REAL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_cc_alerts_created ON cc_alerts(created_at DESC);
    `,
  },
];

class ControlCenterDB {
  constructor(file = DEFAULT_DB_FILE, { now = () => Date.now(), saveDebounceMs = 1500 } = {}) {
    this.file = file;
    this.now = now;
    this.saveDebounceMs = saveDebounceMs;
    this.db = null;
    this.opening = null;
    this.saver = new DeferredSaver({
      file,
      label: 'la base de Control Center',
      debounceMs: saveDebounceMs,
      maxWaitMs: Math.max(saveDebounceMs, 6000),
      serialize: () => Buffer.from(this.db.export()),
    });
  }

  async open() {
    if (this.db) return this;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const SQL = await loadSql();
      this.db = openDatabaseFile(SQL, this.file, { label: 'La base de Control Center' });
      this.db.run('PRAGMA foreign_keys = ON');
      this.migrate();
      this.seedDefaults();
      return this;
    })();
    try {
      return await this.opening;
    } finally {
      this.opening = null;
    }
  }

  migrate() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);
    const applied = new Set(this.all('SELECT version FROM schema_migrations').map(row => Number(row.version)));
    let migrated = false;
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      this.db.run(migration.sql);
      this.db.run('INSERT INTO schema_migrations(version, name, applied_at) VALUES(?,?,?)', [
        migration.version,
        migration.name,
        this.now(),
      ]);
      migrated = true;
    }
    if (migrated || !fs.existsSync(this.file)) this.flush();
  }

  seedDefaults() {
    let seeded = false;
    const timestamp = this.now();
    for (const [key, value] of Object.entries(DEFAULT_PANEL_SETTINGS)) {
      const existing = this.one('SELECT key FROM cc_settings WHERE key=?', [key]);
      if (!existing) {
        this.db.run('INSERT INTO cc_settings(key, value_json, updated_at) VALUES(?,?,?)', [
          key,
          JSON.stringify(value),
          timestamp,
        ]);
        seeded = true;
      }
    }
    if (seeded) this.flush();
  }

  get dirty() { return this.saver.dirty; }

  flush() {
    if (this.db) this.saver.flushSync();
  }

  scheduleSave() {
    this.saver.schedule();
  }

  close() {
    if (!this.db) return;
    try { this.saver.close(); } finally {
      this.db.close();
      this.db = null;
    }
  }

  run(sql, params = [], { immediate = true } = {}) {
    if (!this.db) throw new Error('ControlCenterDB no está abierta.');
    this.db.run(sql, params);
    const changes = this.db.getRowsModified();
    if (immediate) this.flush();
    else this.scheduleSave();
    return changes;
  }

  all(sql, params = []) {
    if (!this.db) throw new Error('ControlCenterDB no está abierta.');
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  one(sql, params = []) {
    return this.all(sql, params)[0] || null;
  }

  getSetting(key) {
    const row = this.one('SELECT value_json FROM cc_settings WHERE key=?', [key]);
    if (!row) return Object.hasOwn(DEFAULT_PANEL_SETTINGS, key) ? structuredClone(DEFAULT_PANEL_SETTINGS[key]) : undefined;
    return safeJsonParse(row.value_json, DEFAULT_PANEL_SETTINGS[key]);
  }

  getAllSettings() {
    const result = structuredClone(DEFAULT_PANEL_SETTINGS);
    for (const row of this.all('SELECT key, value_json FROM cc_settings')) {
      if (row.key.startsWith('_')) continue; // Estado interno (segundo factor, nombres…): nunca sale por la API.
      result[row.key] = safeJsonParse(row.value_json, result[row.key]);
    }
    return result;
  }

  setSetting(key, value) {
    this.run(
      'INSERT OR REPLACE INTO cc_settings(key, value_json, updated_at) VALUES(?,?,?)',
      [String(key), JSON.stringify(value), this.now()],
      { immediate: true },
    );
    return value;
  }

  setSettings(patch) {
    const timestamp = this.now();
    for (const [key, value] of Object.entries(patch || {})) {
      this.db.run('INSERT OR REPLACE INTO cc_settings(key, value_json, updated_at) VALUES(?,?,?)', [
        String(key),
        JSON.stringify(value),
        timestamp,
      ]);
    }
    this.flush();
    return this.getAllSettings();
  }

  getAuthUser(username = 'owner') {
    return this.one('SELECT * FROM cc_auth WHERE username=?', [username]);
  }

  hasAuthUser() {
    const row = this.one('SELECT COUNT(*) AS count FROM cc_auth');
    return Number(row?.count || 0) > 0;
  }

  upsertAuthUser({ username = 'owner', passwordHash, passwordSalt, mustChange = false }) {
    const timestamp = this.now();
    const existing = this.getAuthUser(username);
    if (existing) {
      this.run(
        'UPDATE cc_auth SET password_hash=?, password_salt=?, must_change=?, updated_at=? WHERE username=?',
        [passwordHash, passwordSalt, mustChange ? 1 : 0, timestamp, username],
        { immediate: true },
      );
    } else {
      this.run(
        'INSERT INTO cc_auth(username, password_hash, password_salt, must_change, created_at, updated_at) VALUES(?,?,?,?,?,?)',
        [username, passwordHash, passwordSalt, mustChange ? 1 : 0, timestamp, timestamp],
        { immediate: true },
      );
    }
    return this.getAuthUser(username);
  }

  createSession({ id, tokenHash, csrfToken, username, ip, userAgent, expiresAt }) {
    const timestamp = this.now();
    this.run(
      'INSERT INTO cc_sessions(id, token_hash, csrf_token, username, ip, user_agent, created_at, expires_at, last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [id, tokenHash, csrfToken, username, ip || '', String(userAgent || '').slice(0, 250), timestamp, expiresAt, timestamp],
      { immediate: true },
    );
    return this.one('SELECT * FROM cc_sessions WHERE id=?', [id]);
  }

  getSessionByTokenHash(tokenHash) {
    return this.one('SELECT * FROM cc_sessions WHERE token_hash=? AND revoked_at IS NULL', [tokenHash]);
  }

  touchSession(id) {
    this.run('UPDATE cc_sessions SET last_seen_at=? WHERE id=?', [this.now(), id], { immediate: false });
  }

  revokeSession(id) {
    return this.run('UPDATE cc_sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL', [this.now(), id], { immediate: true });
  }

  revokeAllSessions(username) {
    return this.run('UPDATE cc_sessions SET revoked_at=? WHERE username=? AND revoked_at IS NULL', [this.now(), username], { immediate: true });
  }

  listSessions(at = this.now()) {
    return this.all('SELECT * FROM cc_sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC', [at]);
  }

  /** Actividad agregada para los gráficos: solo cuenta lo que quedó registrado. */
  usageStats(days = 14) {
    const since = this.now() - days * 86_400_000;
    const day = "strftime('%Y-%m-%d', created_at/1000, 'unixepoch', 'localtime')";
    return {
      commandsByDay: this.all(`SELECT ${day} AS day, COUNT(*) AS total, SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) AS failed FROM cc_perf_samples WHERE kind='command' AND created_at>=? GROUP BY day ORDER BY day`, [since]),
      topCommands: this.all("SELECT name, COUNT(*) AS total, SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) AS failed, AVG(duration_ms) AS avg_ms FROM cc_perf_samples WHERE kind='command' AND created_at>=? GROUP BY name ORDER BY total DESC LIMIT 12", [since]),
      topGroups: this.all("SELECT group_jid AS jid, COUNT(*) AS total FROM cc_perf_samples WHERE kind='command' AND group_jid IS NOT NULL AND created_at>=? GROUP BY group_jid ORDER BY total DESC LIMIT 8", [since]),
      downloads: this.all("SELECT platform, COUNT(*) AS total, SUM(CASE WHEN status='ok' THEN 0 ELSE 1 END) AS failed, AVG(latency_ms) AS avg_ms, SUM(COALESCE(size_bytes,0)) AS bytes FROM cc_downloads WHERE created_at>=? GROUP BY platform ORDER BY total DESC", [since]),
    };
  }

  /** Cierra las alertas de una regla cuya causa ya desapareció. */
  resolveAlerts(rule) {
    return this.run("UPDATE cc_alerts SET status='resolved', resolved_at=? WHERE rule=? AND status IN ('active','acknowledged')", [this.now(), rule], { immediate: false });
  }

  purgeExpiredSessions() {
    return this.run('DELETE FROM cc_sessions WHERE expires_at < ? OR revoked_at IS NOT NULL', [this.now() - 86_400_000], { immediate: false });
  }

  getGroupOverride(jid) {
    const row = this.one('SELECT jid, config_json, updated_at FROM cc_group_overrides WHERE jid=?', [jid]);
    if (!row) return null;
    return {
      jid: row.jid,
      config: safeJsonParse(row.config_json, {}),
      updatedAt: row.updated_at,
    };
  }

  setGroupOverride(jid, config) {
    if (!String(jid || '').endsWith('@g.us')) throw new TypeError('JID de grupo inválido.');
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new TypeError('La configuración de grupo debe ser un objeto.');
    const timestamp = this.now();
    this.run(
      'INSERT OR REPLACE INTO cc_group_overrides(jid, config_json, updated_at) VALUES(?,?,?)',
      [jid, JSON.stringify(config), timestamp],
      { immediate: true },
    );
    return this.getGroupOverride(jid);
  }

  deleteGroupOverride(jid) {
    return this.run('DELETE FROM cc_group_overrides WHERE jid=?', [jid], { immediate: true });
  }

  listGroupOverrides() {
    return this.all('SELECT jid, config_json, updated_at FROM cc_group_overrides ORDER BY updated_at DESC').map(row => ({
      jid: row.jid,
      config: safeJsonParse(row.config_json, {}),
      updatedAt: row.updated_at,
    }));
  }

  getUserPermission(userId) {
    const row = this.one('SELECT * FROM cc_user_permissions WHERE user_id=?', [userId]);
    if (!row) return null;
    return {
      userId: row.user_id,
      role: row.role,
      permissions: safeJsonParse(row.permissions_json, {}),
      blocked: Boolean(row.blocked),
      updatedAt: row.updated_at,
    };
  }

  setUserPermission(userId, { role = 'user', permissions = {}, blocked = false } = {}) {
    if (!userId || typeof userId !== 'string') throw new TypeError('Identificador de usuario inválido.');
    const timestamp = this.now();
    this.run(
      'INSERT OR REPLACE INTO cc_user_permissions(user_id, role, permissions_json, blocked, updated_at) VALUES(?,?,?,?,?)',
      [userId, role, JSON.stringify(permissions || {}), blocked ? 1 : 0, timestamp],
      { immediate: true },
    );
    return this.getUserPermission(userId);
  }

  listUserPermissions() {
    return this.all('SELECT * FROM cc_user_permissions ORDER BY updated_at DESC').map(row => ({
      userId: row.user_id,
      role: row.role,
      permissions: safeJsonParse(row.permissions_json, {}),
      blocked: Boolean(row.blocked),
      updatedAt: row.updated_at,
    }));
  }

  setCommandPermission(command, scopeJid = '*', { allowed = true, allowedRoles = [] } = {}) {
    this.run(
      'INSERT OR REPLACE INTO cc_command_permissions(command, scope_jid, allowed, allowed_roles_json, updated_at) VALUES(?,?,?,?,?)',
      [String(command).toLowerCase(), scopeJid || '*', allowed ? 1 : 0, JSON.stringify(Array.isArray(allowedRoles) ? allowedRoles : []), this.now()],
      { immediate: true },
    );
  }

  listCommandPermissions() {
    return this.all('SELECT * FROM cc_command_permissions ORDER BY command, scope_jid').map(row => ({
      command: row.command,
      scopeJid: row.scope_jid,
      allowed: Boolean(row.allowed),
      allowedRoles: safeJsonParse(row.allowed_roles_json, []),
      updatedAt: row.updated_at,
    }));
  }

  upsertContact({ jid, phone = null, lid = null, name = null, groupJid = null, isCommand = false }) {
    if (!jid) return null;
    const timestamp = this.now();
    const existing = this.one('SELECT * FROM cc_contacts WHERE jid=?', [jid]);
    const groups = new Set(existing ? safeJsonParse(existing.groups_json, []) : []);
    if (groupJid) groups.add(groupJid);
    const nextName = name && String(name).trim() ? String(name).trim().slice(0, 120) : (existing?.name || null);
    const nextPhone = phone || existing?.phone || null;
    const nextLid = lid || existing?.lid || null;
    const msgCount = (existing?.message_count || 0) + 1;
    const cmdCount = (existing?.command_count || 0) + (isCommand ? 1 : 0);
    this.run(
      `INSERT OR REPLACE INTO cc_contacts(jid, phone, lid, name, last_seen_at, message_count, command_count, groups_json, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      [jid, nextPhone, nextLid, nextName, timestamp, msgCount, cmdCount, JSON.stringify([...groups]), timestamp],
      { immediate: false },
    );
    return this.getContact(jid);
  }

  ensureContactSeen({ jid, phone = null, lid = null, name = null, groupJid = null }) {
    if (!jid) return null;
    const timestamp = this.now();
    const existing = this.one('SELECT * FROM cc_contacts WHERE jid=?', [jid]);
    const groups = new Set(existing ? safeJsonParse(existing.groups_json, []) : []);
    if (groupJid) groups.add(groupJid);
    const nextName = name && String(name).trim() ? String(name).trim().slice(0, 120) : (existing?.name || null);
    const nextPhone = phone || existing?.phone || null;
    const nextLid = lid || existing?.lid || null;
    const groupsJson = JSON.stringify([...groups]);
    if (existing && existing.name === nextName && existing.phone === nextPhone && existing.lid === nextLid
      && existing.groups_json === groupsJson) return this.getContact(jid);
    this.run(
      `INSERT OR REPLACE INTO cc_contacts(jid, phone, lid, name, last_seen_at, message_count, command_count, groups_json, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      [
        jid,
        nextPhone,
        nextLid,
        nextName,
        existing?.last_seen_at || timestamp,
        existing?.message_count || 0,
        existing?.command_count || 0,
        JSON.stringify([...groups]),
        timestamp,
      ],
      { immediate: false },
    );
    return this.getContact(jid);
  }

  getContact(jid) {
    const row = this.one('SELECT * FROM cc_contacts WHERE jid=?', [jid]);
    if (!row) return null;
    return {
      jid: row.jid,
      phone: row.phone,
      lid: row.lid,
      name: row.name,
      lastSeenAt: row.last_seen_at,
      messageCount: row.message_count,
      commandCount: row.command_count,
      groups: safeJsonParse(row.groups_json, []),
      updatedAt: row.updated_at,
    };
  }

  listContacts({ search = '', groupJid = '', limit = 100, offset = 0 } = {}) {
    const rows = this.all('SELECT * FROM cc_contacts ORDER BY last_seen_at DESC');
    const needle = String(search || '').trim().toLowerCase();
    const filtered = rows
      .map(row => ({
        jid: row.jid,
        phone: row.phone,
        lid: row.lid,
        name: row.name,
        lastSeenAt: row.last_seen_at,
        messageCount: row.message_count,
        commandCount: row.command_count,
        groups: safeJsonParse(row.groups_json, []),
        updatedAt: row.updated_at,
      }))
      .filter(item => {
        if (groupJid && !item.groups.includes(groupJid)) return false;
        if (!needle) return true;
        return `${item.name || ''} ${item.phone || ''} ${item.jid} ${item.lid || ''}`.toLowerCase().includes(needle);
      });
    return {
      total: filtered.length,
      items: filtered.slice(offset, offset + limit),
    };
  }

  recordDownload(entry) {
    const id = entry.id || crypto.randomUUID();
    const timestamp = entry.createdAt || this.now();
    this.run(
      `INSERT INTO cc_downloads(id, chat_id, sender_id, platform, command, query_or_url, title, artist, duration_sec, size_bytes, status, error_message, latency_ms, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        entry.chatId || null,
        entry.senderId || null,
        String(entry.platform || 'unknown'),
        String(entry.command || 'unknown'),
        String(entry.queryOrUrl || '').slice(0, 500),
        entry.title ? String(entry.title).slice(0, 200) : null,
        entry.artist ? String(entry.artist).slice(0, 150) : null,
        Number.isFinite(entry.durationSec) ? entry.durationSec : null,
        Number.isFinite(entry.sizeBytes) ? entry.sizeBytes : null,
        String(entry.status || 'ok'),
        entry.errorMessage ? String(entry.errorMessage).slice(0, 500) : null,
        Number.isFinite(entry.latencyMs) ? entry.latencyMs : null,
        timestamp,
      ],
      { immediate: false },
    );
    return id;
  }

  listDownloads({ platform = '', status = '', search = '', limit = 50, offset = 0 } = {}) {
    const clauses = [];
    const params = [];
    if (platform) { clauses.push('platform=?'); params.push(platform); }
    if (status) { clauses.push('status=?'); params.push(status); }
    if (search) {
      clauses.push('(LOWER(COALESCE(title, \'\')) LIKE ? OR LOWER(COALESCE(artist, \'\')) LIKE ? OR LOWER(query_or_url) LIKE ?)');
      const like = `%${String(search).toLowerCase()}%`;
      params.push(like, like, like);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = Number(this.one(`SELECT COUNT(*) AS count FROM cc_downloads ${where}`, params)?.count || 0);
    const items = this.all(`SELECT * FROM cc_downloads ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
    return { total, items };
  }

  recordError({ fingerprint, correlationId, level = 'error', module = 'core', groupJid = null, errorType = 'Error', message, stack = null, context = {} }) {
    const timestamp = this.now();
    const existing = this.one('SELECT * FROM cc_errors WHERE fingerprint=?', [fingerprint]);
    if (existing) {
      const nextStatus = existing.status === 'resolved' ? 'open' : existing.status;
      this.run(
        `UPDATE cc_errors SET correlation_id=?, level=?, message=?, stack=?, context_json=?, count=count+1, status=?, last_seen_at=?, resolved_at=CASE WHEN ?='open' THEN NULL ELSE resolved_at END WHERE id=?`,
        [correlationId, level, message, stack, JSON.stringify(context || {}), nextStatus, timestamp, nextStatus, existing.id],
        { immediate: false },
      );
      return this.getErrorById(existing.id);
    }
    const id = crypto.randomUUID();
    this.run(
      `INSERT INTO cc_errors(id, fingerprint, correlation_id, level, module, group_jid, error_type, message, stack, context_json, count, status, first_seen_at, last_seen_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,1,'open',?,?)`,
      [id, fingerprint, correlationId, level, module, groupJid, errorType, message, stack, JSON.stringify(context || {}), timestamp, timestamp],
      { immediate: false },
    );
    return this.getErrorById(id);
  }

  getErrorById(id) {
    const row = this.one('SELECT * FROM cc_errors WHERE id=?', [id]);
    if (!row) return null;
    return {
      ...row,
      context: safeJsonParse(row.context_json, {}),
    };
  }

  listErrors({ level = '', module = '', groupJid = '', errorType = '', status = '', since = 0, limit = 100, offset = 0 } = {}) {
    const clauses = [];
    const params = [];
    if (level) { clauses.push('level=?'); params.push(level); }
    if (module) { clauses.push('module=?'); params.push(module); }
    if (groupJid) { clauses.push('group_jid=?'); params.push(groupJid); }
    if (errorType) { clauses.push('error_type=?'); params.push(errorType); }
    if (status) { clauses.push('status=?'); params.push(status); }
    if (since) { clauses.push('last_seen_at >= ?'); params.push(Number(since)); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = Number(this.one(`SELECT COUNT(*) AS count FROM cc_errors ${where}`, params)?.count || 0);
    const items = this.all(`SELECT * FROM cc_errors ${where} ORDER BY last_seen_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset])
      .map(row => ({ ...row, context: safeJsonParse(row.context_json, {}) }));
    return { total, items };
  }

  updateErrorStatus(id, status) {
    if (!['open', 'investigating', 'resolved'].includes(status)) {
      throw new TypeError('Estado de error inválido.');
    }
    const resolvedAt = status === 'resolved' ? this.now() : null;
    this.run('UPDATE cc_errors SET status=?, resolved_at=? WHERE id=?', [status, resolvedAt, id], { immediate: true });
    return this.getErrorById(id);
  }

  recordAudit({ actor = 'owner', action, target = null, details = {}, ip = null }) {
    this.run(
      'INSERT INTO cc_audit_log(actor, action, target, details_json, ip, created_at) VALUES(?,?,?,?,?,?)',
      [actor, action, target, JSON.stringify(details || {}), ip, this.now()],
      { immediate: false },
    );
  }

  listAudit({ limit = 100, offset = 0 } = {}) {
    return this.all('SELECT * FROM cc_audit_log ORDER BY created_at DESC LIMIT ? OFFSET ?', [limit, offset]).map(row => ({
      ...row,
      details: safeJsonParse(row.details_json, {}),
    }));
  }

  recordPerfSample({ kind, name, module = null, provider = null, groupJid = null, durationMs, ok = true, meta = {} }) {
    this.run(
      'INSERT INTO cc_perf_samples(kind, name, module, provider, group_jid, duration_ms, ok, meta_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [kind, name, module, provider, groupJid, Number(durationMs) || 0, ok ? 1 : 0, JSON.stringify(meta || {}), this.now()],
      { immediate: false },
    );
  }

  queryPerfSamples({ kind = '', name = '', module = '', provider = '', groupJid = '', since = 0, limit = 1000 } = {}) {
    const clauses = [];
    const params = [];
    if (kind) { clauses.push('kind=?'); params.push(kind); }
    if (name) { clauses.push('name=?'); params.push(name); }
    if (module) { clauses.push('module=?'); params.push(module); }
    if (provider) { clauses.push('provider=?'); params.push(provider); }
    if (groupJid) { clauses.push('group_jid=?'); params.push(groupJid); }
    if (since) { clauses.push('created_at >= ?'); params.push(Number(since)); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.all(`SELECT * FROM cc_perf_samples ${where} ORDER BY created_at DESC LIMIT ?`, [...params, limit])
      .map(row => ({ ...row, ok: Boolean(row.ok), meta: safeJsonParse(row.meta_json, {}) }));
  }

  recordAlert({ rule, severity = 'warning', message, value = null, threshold = null }) {
    const id = crypto.randomUUID();
    this.run(
      'INSERT INTO cc_alerts(id, rule, severity, message, value, threshold, status, created_at) VALUES(?,?,?,?,?,?,?,?)',
      [id, rule, severity, message, value, threshold, 'active', this.now()],
      { immediate: false },
    );
    return this.one('SELECT * FROM cc_alerts WHERE id=?', [id]);
  }

  listAlerts({ status = '', limit = 50 } = {}) {
    const where = status ? 'WHERE status=?' : '';
    const params = status ? [status, limit] : [limit];
    return this.all(`SELECT * FROM cc_alerts ${where} ORDER BY created_at DESC LIMIT ?`, params);
  }

  updateAlertStatus(id, status) {
    if (!['active', 'acknowledged', 'resolved'].includes(status)) {
      throw new TypeError('Estado de alerta inválido.');
    }
    const resolvedAt = status === 'resolved' ? this.now() : null;
    this.run('UPDATE cc_alerts SET status=?, resolved_at=? WHERE id=?', [status, resolvedAt, id], { immediate: true });
    return this.one('SELECT * FROM cc_alerts WHERE id=?', [id]);
  }

  pruneOldRecords() {
    const settings = this.getAllSettings();
    const now = this.now();
    const errorCutoff = now - Number(settings.errorRetentionDays || 30) * 86_400_000;
    const perfCutoff = now - Number(settings.perfRetentionDays || 14) * 86_400_000;
    const dlCutoff = now - Number(settings.downloadRetentionDays || 30) * 86_400_000;
    // Un problema que lleva un día sin repetirse se cierra solo; si vuelve a ocurrir, se reabre.
    this.db.run("UPDATE cc_errors SET status='resolved', resolved_at=? WHERE status='open' AND last_seen_at < ?", [now, now - 86_400_000]);
    this.db.run("DELETE FROM cc_errors WHERE status='resolved' AND last_seen_at < ?", [errorCutoff]);
    this.db.run('DELETE FROM cc_perf_samples WHERE created_at < ?', [perfCutoff]);
    this.db.run('DELETE FROM cc_downloads WHERE created_at < ?', [dlCutoff]);
    this.db.run("DELETE FROM cc_alerts WHERE status='resolved' AND created_at < ?", [now - 30 * 86_400_000]);
    this.db.run('DELETE FROM cc_audit_log WHERE created_at < ?', [now - 365 * 86_400_000]);
    this.db.run('DELETE FROM cc_sessions WHERE expires_at < ? OR revoked_at IS NOT NULL', [now - 86_400_000]);
    const maxPerf = Math.max(100, Number(settings.maxPerfSamples) || 20000);
    this.db.run(
      'DELETE FROM cc_perf_samples WHERE id NOT IN (SELECT id FROM cc_perf_samples ORDER BY created_at DESC LIMIT ?)',
      [maxPerf],
    );
    const maxErr = Math.max(100, Number(settings.maxErrorsStored) || 5000);
    this.db.run(
      'DELETE FROM cc_errors WHERE id NOT IN (SELECT id FROM cc_errors ORDER BY last_seen_at DESC LIMIT ?)',
      [maxErr],
    );
    this.db.run('VACUUM');
    this.scheduleSave();
  }
}

module.exports = {
  ControlCenterDB,
  DEFAULT_DB_FILE,
  DEFAULT_PANEL_SETTINGS,
  MIGRATIONS,
};
