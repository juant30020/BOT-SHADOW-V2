'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { GROUPS_DIR } = require('../config/paths');
const { DeferredSaver, openDatabaseFile } = require('../utils/persistence');
const { identity: sharedIdentity } = require('./identity');

const DEFAULT_ROOT = GROUPS_DIR;
const MESSAGE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const MESSAGE_MAX_ROWS = 20_000;
const PRUNE_EVERY = 500;
let sqlPromise;

function loadSql() {
  if (!sqlPromise) sqlPromise = require('sql.js/dist/sql-wasm-inline.js')();
  return sqlPromise;
}

function clean(value, max = 240) {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null;
}

function memberId(value) {
  if (typeof value === 'string') return value;
  return value?.id || value?.jid || value?.participant || value?.lid || value?.phoneNumber || null;
}

function phoneOf(value) {
  const raw = String(value || '');
  return /@(?:s\.whatsapp\.net|c\.us)$/.test(raw)
    ? raw.split('@')[0].split(':')[0].replace(/\D/g, '') || null
    : null;
}

function canonicalPair(a, b) {
  return [String(a || ''), String(b || '')].sort();
}

class GroupDataStore {
  constructor(rootDir = DEFAULT_ROOT, { saveDebounceMs = 1500, now = () => Date.now(), identity = sharedIdentity } = {}) {
    this.rootDir = rootDir;
    this.saveDebounceMs = saveDebounceMs;
    this.now = now;
    this.identity = identity;
    this.groups = new Map();
  }

  /** Una persona puede figurar por teléfono o por LID: se consultan ambas formas. */
  expandIds(targetIds) {
    return [...new Set((Array.isArray(targetIds) ? targetIds : [targetIds]).filter(Boolean)
      .flatMap(id => [String(id), ...this.identity.idsOf(id)]))];
  }

  fileFor(groupJid) {
    if (!String(groupJid || '').endsWith('@g.us')) throw new TypeError('groupJid inválido.');
    const hash = crypto.createHash('sha256').update(String(groupJid)).digest('hex').slice(0, 20);
    return path.join(this.rootDir, `group-${hash}.sqlite`);
  }

  async open(groupJid) {
    const key = String(groupJid);
    const cached = this.groups.get(key);
    if (cached?.db) return cached;
    if (cached?.opening) return cached.opening;
    const state = cached || { db: null, saver: null, opening: null, inserted: 0 };
    state.opening = (async () => {
      const SQL = await loadSql();
      const file = this.fileFor(key);
      state.db = openDatabaseFile(SQL, file, { label: `La base del grupo ${path.basename(file)}` });
      state.file = file;
      state.saver = new DeferredSaver({
        file,
        label: `la base ${path.basename(file)}`,
        debounceMs: this.saveDebounceMs,
        maxWaitMs: Math.max(this.saveDebounceMs, 6000),
        serialize: () => Buffer.from(state.db.export()),
      });
      state.db.run('PRAGMA foreign_keys = ON');
      state.db.run(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS group_info (
          jid TEXT PRIMARY KEY,
          subject TEXT,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS members (
          jid TEXT PRIMARY KEY,
          phone TEXT,
          lid TEXT,
          name TEXT,
          notify TEXT,
          push_name TEXT,
          admin TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          joined_at INTEGER,
          last_seen_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_group_members_phone ON members(phone);
        CREATE TABLE IF NOT EXISTS couples (
          member_a TEXT NOT NULL,
          member_b TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          forced INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          ended_at INTEGER,
          PRIMARY KEY(member_a, member_b)
        );
        CREATE INDEX IF NOT EXISTS idx_group_couples_active ON couples(active);
        CREATE TABLE IF NOT EXISTS social_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          command TEXT NOT NULL,
          actor TEXT,
          members_json TEXT NOT NULL,
          result TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          message_id TEXT PRIMARY KEY,
          sender TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_group_messages_sender ON messages(sender, created_at DESC);
        CREATE TABLE IF NOT EXISTS moderation_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_jid TEXT NOT NULL,
          type TEXT NOT NULL,
          scope TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL,
          actor_jid TEXT NOT NULL,
          actor_owner INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT 'admin',
          created_at INTEGER NOT NULL,
          expires_at INTEGER,
          active INTEGER NOT NULL DEFAULT 1,
          revoked_at INTEGER,
          revoked_by TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_moderation_active ON moderation_rules(type,target_jid,active,expires_at);
        CREATE TABLE IF NOT EXISTS reports (
          id TEXT PRIMARY KEY,
          target_jid TEXT NOT NULL,
          reporter_jid TEXT NOT NULL,
          reason TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          action TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_reports_target_status ON reports(target_jid,status,created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_open_reporter ON reports(target_jid,reporter_jid) WHERE status='open';
        CREATE TABLE IF NOT EXISTS report_message_tickets (
          chat_jid TEXT NOT NULL,
          message_id TEXT NOT NULL,
          ticket TEXT NOT NULL,
          PRIMARY KEY(chat_jid,message_id)
        );
        CREATE TABLE IF NOT EXISTS warnings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_jid TEXT NOT NULL,
          actor_jid TEXT NOT NULL,
          reason TEXT NOT NULL,
          message TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_warnings_target ON warnings(target_jid,created_at DESC);
      `);
      const warningColumns = state.db.exec('PRAGMA table_info(warnings)')[0]?.values || [];
      if (!warningColumns.some(column => column[1] === 'message')) {
        state.db.run("ALTER TABLE warnings ADD COLUMN message TEXT NOT NULL DEFAULT ''");
      }
      state.db.run('INSERT OR IGNORE INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)', [1, 'group_social_schema', this.now()]);
      this.pruneMessages(state);
      this.groups.set(key, state);
      this.save(state);
      return state;
    })();
    this.groups.set(key, state);
    try { return await state.opening; } catch (error) {
      // Un fallo al abrir no puede dejar el grupo inutilizable hasta el reinicio.
      if (this.groups.get(key) === state) this.groups.delete(key);
      throw error;
    } finally { state.opening = null; }
  }

  rows(state, sql, params = []) {
    const stmt = state.db.prepare(sql);
    stmt.bind(params);
    const result = [];
    while (stmt.step()) result.push(stmt.getAsObject());
    stmt.free();
    return result;
  }

  one(state, sql, params = []) { return this.rows(state, sql, params)[0] || null; }

  save(state) { if (state?.db) state.saver.flushSync(); }

  scheduleSave(state) { state.saver.schedule(); }

  pruneMessages(state) {
    state.db.run('DELETE FROM messages WHERE created_at<?', [this.now() - MESSAGE_RETENTION_MS]);
    state.db.run('DELETE FROM messages WHERE message_id NOT IN (SELECT message_id FROM messages ORDER BY created_at DESC LIMIT ?)', [MESSAGE_MAX_ROWS]);
  }

  /** Actualiza un miembro sin borrar jamás un dato conocido con uno vacío. */
  upsertMember(state, raw, { active = true, at = this.now() } = {}) {
    const jid = memberId(raw);
    if (!jid) return null;
    const person = this.identity.learn(typeof raw === 'object' ? raw : { jid });
    const phone = clean(phoneOf(raw?.phoneNumber) || phoneOf(jid) || person?.phone, 40);
    const lid = clean(raw?.lid || (String(jid).endsWith('@lid') ? jid : null) || (person?.lid ? `${person.lid}@lid` : null), 120);
    state.db.run(`
      INSERT INTO members(jid,phone,lid,name,notify,push_name,admin,active,joined_at,last_seen_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(jid) DO UPDATE SET
        phone=COALESCE(excluded.phone,phone), lid=COALESCE(excluded.lid,lid),
        name=COALESCE(excluded.name,name), notify=COALESCE(excluded.notify,notify),
        push_name=COALESCE(excluded.push_name,push_name), admin=excluded.admin, active=excluded.active,
        joined_at=CASE WHEN active=0 AND excluded.active=1 THEN excluded.joined_at ELSE COALESCE(joined_at,excluded.joined_at) END,
        last_seen_at=excluded.last_seen_at, updated_at=excluded.updated_at
    `, [jid, phone, lid, clean(raw?.name, 120), clean(raw?.notify, 120), clean(raw?.pushName || person?.pushName, 120),
      clean(raw?.admin, 30), active ? 1 : 0, at, at, at]);
    return jid;
  }

  async syncGroup(groupJid, metadata = {}) {
    const state = await this.open(groupJid);
    const at = this.now();
    state.db.run(`INSERT INTO group_info(jid,subject,updated_at) VALUES(?,?,?)
      ON CONFLICT(jid) DO UPDATE SET subject=COALESCE(excluded.subject,subject), updated_at=excluded.updated_at`,
    [groupJid, clean(metadata?.subject, 200), at]);
    const present = new Set();
    for (const raw of metadata?.participants || []) {
      const jid = this.upsertMember(state, raw, { at });
      if (jid) present.add(jid);
    }
    // La lista de WhatsApp es completa: quien ya no figura salió mientras el bot no miraba.
    if (present.size) {
      for (const row of this.rows(state, 'SELECT jid FROM members WHERE active=1')) {
        if (!present.has(row.jid)) state.db.run('UPDATE members SET active=0, updated_at=? WHERE jid=?', [at, row.jid]);
      }
    }
    this.scheduleSave(state);
    return state.file;
  }

  /** Guarda el nombre visible que llega con cada mensaje. */
  async recordName(groupJid, jid, pushName) {
    const name = clean(pushName, 120);
    if (!name || !jid) return false;
    const state = await this.open(groupJid);
    const ids = this.expandIds(jid);
    state.db.run(`UPDATE members SET push_name=? WHERE jid IN (${ids.map(() => '?').join(',')}) AND COALESCE(push_name,'')<>?`, [name, ...ids, name]);
    const changed = state.db.getRowsModified() > 0;
    if (changed) this.scheduleSave(state);
    return changed;
  }

  async recordMembers(groupJid, participants = [], { active = true } = {}) {
    const state = await this.open(groupJid);
    const at = this.now();
    for (const raw of participants) {
      const jid = this.upsertMember(state, raw, { active, at });
      if (jid && !active) {
        const ids = this.expandIds(jid);
        state.db.run(`UPDATE members SET active=0, updated_at=? WHERE jid IN (${ids.map(() => '?').join(',')})`, [at, ...ids]);
      }
    }
    this.scheduleSave(state);
  }

  async recordMessage(groupJid, messageId, sender, text, { isCommand = false } = {}) {
    const value = clean(text, 1200);
    if (!value || !sender || isCommand || /^[#.!/]/u.test(value)) return false;
    const state = await this.open(groupJid);
    const id = clean(messageId, 180) || crypto.createHash('sha256').update(`${sender}:${value}:${this.now()}`).digest('hex');
    state.db.run('INSERT OR IGNORE INTO messages(message_id,sender,text,created_at) VALUES(?,?,?,?)', [id, sender, value, this.now()]);
    if (++state.inserted % PRUNE_EVERY === 0) this.pruneMessages(state);
    this.scheduleSave(state);
    return true;
  }

  async messagesForMembers(groupJid, members, limitPerMember = 8) {
    const state = await this.open(groupJid);
    const ids = this.expandIds(members || []);
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.rows(state, `SELECT message_id,sender,text,created_at FROM messages WHERE sender IN (${placeholders}) ORDER BY created_at DESC`, ids);
    const counts = new Map();
    return rows.filter(row => {
      const count = counts.get(row.sender) || 0;
      if (count >= limitPerMember) return false;
      counts.set(row.sender, count + 1);
      return true;
    });
  }

  async createPair(groupJid, a, b, { forced = false } = {}) {
    const state = await this.open(groupJid);
    const [memberA, memberB] = canonicalPair(a, b);
    state.db.run('INSERT OR REPLACE INTO couples(member_a,member_b,created_at,forced,active,ended_at) VALUES(?,?,?,?,1,NULL)', [memberA, memberB, this.now(), forced ? 1 : 0]);
    this.save(state);
  }

  async hasPair(groupJid, a, b) {
    const state = await this.open(groupJid);
    const [memberA, memberB] = canonicalPair(a, b);
    return !!this.one(state, 'SELECT 1 FROM couples WHERE member_a=? AND member_b=? AND active=1', [memberA, memberB]);
  }

  async findPair(groupJid, member) {
    const state = await this.open(groupJid);
    return this.one(state, 'SELECT member_a,member_b FROM couples WHERE active=1 AND (member_a=? OR member_b=?) LIMIT 1', [member, member]);
  }

  async removePair(groupJid, a, b) {
    const state = await this.open(groupJid);
    const [memberA, memberB] = canonicalPair(a, b);
    const changed = state.db.run('UPDATE couples SET active=0, ended_at=? WHERE member_a=? AND member_b=? AND active=1', [this.now(), memberA, memberB]);
    const count = state.db.getRowsModified();
    this.save(state);
    return count > 0 || !!changed;
  }

  async recordSocialEvent(groupJid, command, actor, members, result) {
    const state = await this.open(groupJid);
    state.db.run('INSERT INTO social_events(command,actor,members_json,result,created_at) VALUES(?,?,?,?,?)', [command, actor || null, JSON.stringify(members || []), result || 'ok', this.now()]);
    this.scheduleSave(state);
  }

  async addModerationRule(groupJid, {
    targetJid, type, scope = '', reason, actorJid, actorOwner = false, source = 'admin', expiresAt = null,
  }) {
    if (!['silence', 'ban'].includes(type)) throw new TypeError('Tipo de regla de moderación inválido.');
    const state = await this.open(groupJid);
    state.db.run(`
      INSERT INTO moderation_rules(target_jid,type,scope,reason,actor_jid,actor_owner,source,created_at,expires_at,active)
      VALUES(?,?,?,?,?,?,?,?,?,1)
    `, [
      clean(targetJid, 160), type, clean(scope, 80) || '', clean(reason, 500) || 'Sin motivo',
      clean(actorJid, 160), actorOwner ? 1 : 0, clean(source, 40) || 'admin',
      this.now(), Number.isFinite(expiresAt) ? expiresAt : null,
    ]);
    const id = state.db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    this.save(state);
    return this.one(state, 'SELECT * FROM moderation_rules WHERE id=?', [id]);
  }

  async activeModerationRules(groupJid, targetIds, type, at = this.now()) {
    const ids = this.expandIds(targetIds);
    if (!ids.length) return [];
    const state = await this.open(groupJid);
    const placeholders = ids.map(() => '?').join(',');
    return this.rows(state, `
      SELECT * FROM moderation_rules
      WHERE target_jid IN (${placeholders}) AND type=? AND active=1
        AND (expires_at IS NULL OR expires_at>?)
      ORDER BY created_at DESC
    `, [...ids, type, at]);
  }

  async revokeModerationRules(groupJid, targetIds, type, { owner = false, revokedBy = '', scopes = null } = {}) {
    const ids = this.expandIds(targetIds);
    if (!ids.length) return { revoked: 0, remaining: 0 };
    const state = await this.open(groupJid);
    const placeholders = ids.map(() => '?').join(',');
    const scoped = Array.isArray(scopes) && scopes.length > 0;
    const scopeClause = scoped ? ` AND scope IN (${scopes.map(() => '?').join(',')})` : '';
    const scopeParams = scoped ? scopes : [];
    state.db.run(`
      UPDATE moderation_rules SET active=0,revoked_at=?,revoked_by=?
      WHERE target_jid IN (${placeholders}) AND type=? AND active=1
        AND (expires_at IS NULL OR expires_at>?)
        AND (?=1 OR actor_owner=0)
        ${scopeClause}
    `, [this.now(), clean(revokedBy, 160), ...ids, type, this.now(), owner ? 1 : 0, ...scopeParams]);
    const revoked = state.db.getRowsModified();
    if (revoked) this.save(state);
    const remaining = this.rows(state, `
      SELECT id FROM moderation_rules
      WHERE target_jid IN (${placeholders}) AND type=? AND active=1
        AND (expires_at IS NULL OR expires_at>?)
        ${scopeClause}
    `, [...ids, type, this.now(), ...scopeParams]).length;
    return { revoked, remaining };
  }

  async addWarning(groupJid, targetJid, actorJid, reason, message = '') {
    const state = await this.open(groupJid);
    state.db.run(
      'INSERT INTO warnings(target_jid,actor_jid,reason,message,created_at) VALUES(?,?,?,?,?)',
      [clean(targetJid, 160), clean(actorJid, 160), clean(reason, 500), clean(message, 500) || '', this.now()],
    );
    const id = state.db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    this.save(state);
    return this.one(state, 'SELECT * FROM warnings WHERE id=?', [id]);
  }

  async createReport(groupJid, targetJid, reporterJid, reason) {
    const state = await this.open(groupJid);
    const targets = this.expandIds(targetJid);
    const reporters = this.expandIds(reporterJid);
    const inTargets = `target_jid IN (${targets.map(() => '?').join(',')})`;
    const countOpen = () => this.one(state, `SELECT COUNT(*) AS count FROM reports WHERE ${inTargets} AND status='open'`, targets).count;
    const duplicate = this.one(state,
      `SELECT id FROM reports WHERE ${inTargets} AND reporter_jid IN (${reporters.map(() => '?').join(',')}) AND status='open'`,
      [...targets, ...reporters]);
    if (duplicate) return { duplicate: true, count: countOpen() };
    const id = crypto.randomUUID();
    const createdAt = this.now();
    state.db.run(
      'INSERT INTO reports(id,target_jid,reporter_jid,reason,status,created_at) VALUES(?,?,?,?,?,?)',
      [id, clean(targetJid, 160), clean(reporterJid, 160), clean(reason, 500), 'open', createdAt],
    );
    const count = countOpen();
    const silenced = count >= 3;
    if (silenced) {
      state.db.run(`UPDATE reports SET status='auto-silenced' WHERE ${inTargets} AND status='open'`, targets);
      state.db.run(`
        INSERT INTO moderation_rules(target_jid,type,scope,reason,actor_jid,actor_owner,source,created_at,expires_at,active)
        VALUES(?, 'silence', '', ?, 'report-threshold', 0, 'report-threshold', ?, NULL, 1)
      `, [clean(targetJid, 160), 'Silencio automático tras tres denuncias', createdAt]);
    }
    this.save(state);
    return { duplicate: false, id, ticket: `${Buffer.from(groupJid).toString('base64url')}.${id}`, count, silenced };
  }

  async findReport(ticket) {
    const [encodedGroup, id, extra] = String(ticket || '').split('.');
    if (!encodedGroup || !id || extra !== undefined || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    let groupJid;
    try { groupJid = Buffer.from(encodedGroup, 'base64url').toString('utf8'); } catch { return null; }
    if (!groupJid.endsWith('@g.us') || Buffer.from(groupJid).toString('base64url') !== encodedGroup) return null;
    const state = await this.open(groupJid);
    const report = this.one(state, 'SELECT * FROM reports WHERE id=?', [id]);
    return report ? { ...report, groupJid, ticket } : null;
  }

  async linkReportMessage(mappingGroupJid, chatJid, messageId, ticket) {
    if (!messageId || !ticket) return false;
    const state = await this.open(mappingGroupJid);
    state.db.run(
      'INSERT OR REPLACE INTO report_message_tickets(chat_jid,message_id,ticket) VALUES(?,?,?)',
      [clean(chatJid, 160), clean(messageId, 180), clean(ticket, 300)],
    );
    this.save(state);
    return true;
  }

  async reportTicketForMessage(mappingGroupJid, chatJid, messageId) {
    if (!messageId) return null;
    const state = await this.open(mappingGroupJid);
    return this.one(state,
      `SELECT ticket FROM report_message_tickets WHERE message_id=?
       ORDER BY CASE WHEN chat_jid=? THEN 0 ELSE 1 END LIMIT 1`,
      [clean(messageId, 180), clean(chatJid, 160)],
    )?.ticket || null;
  }

  async listReports(groupJid, { statuses = ['open', 'auto-silenced'], limit = 20 } = {}) {
    if (!statuses.length) return [];
    const state = await this.open(groupJid);
    const placeholders = statuses.map(() => '?').join(',');
    return this.rows(state, `
      SELECT id,target_jid,reporter_jid,reason,status,created_at
      FROM reports WHERE status IN (${placeholders})
      ORDER BY created_at DESC LIMIT ?
    `, [...statuses, Math.max(1, Math.min(Number(limit) || 20, 100))])
      .map(report => ({
        ...report,
        groupJid,
        ticket: `${Buffer.from(groupJid).toString('base64url')}.${report.id}`,
      }));
  }

  async moderationSummary(groupJid, since = 0) {
    const state = await this.open(groupJid);
    const activeAt = this.now();
    const activeSilences = this.one(state, `
      SELECT COUNT(*) AS count FROM moderation_rules
      WHERE type='silence' AND active=1 AND (expires_at IS NULL OR expires_at>?)
    `, [activeAt]).count;
    const activeBans = this.one(state, `
      SELECT COUNT(*) AS count FROM moderation_rules
      WHERE type='ban' AND active=1 AND (expires_at IS NULL OR expires_at>?)
    `, [activeAt]).count;
    const openReports = this.one(state, "SELECT COUNT(*) AS count FROM reports WHERE status IN ('open','auto-silenced')").count;
    const recentReports = this.one(state, 'SELECT COUNT(*) AS count FROM reports WHERE created_at>=?', [since]).count;
    const recentWarnings = this.one(state, 'SELECT COUNT(*) AS count FROM warnings WHERE created_at>=?', [since]).count;
    return { activeSilences, activeBans, openReports, recentReports, recentWarnings };
  }

  async resolveReport(groupJid, id, action) {
    const state = await this.open(groupJid);
    state.db.run(
      "UPDATE reports SET status='resolved',action=? WHERE id=? AND status IN ('open','auto-silenced')",
      [clean(action, 40), id],
    );
    const changed = state.db.getRowsModified() > 0;
    if (changed) this.save(state);
    return changed;
  }

  async clearReportSilence(groupJid, targetIds) {
    const ids = this.expandIds(targetIds);
    if (!ids.length) return 0;
    const state = await this.open(groupJid);
    const placeholders = ids.map(() => '?').join(',');
    state.db.run(`
      UPDATE moderation_rules SET active=0,revoked_at=?,revoked_by='member-removed'
      WHERE target_jid IN (${placeholders}) AND type='silence' AND source='report-threshold' AND active=1
    `, [this.now(), ...ids]);
    const count = state.db.getRowsModified();
    if (count) this.save(state);
    return count;
  }

  /** Reglas vigentes de un grupo, para el panel. */
  async listModerationRules(groupJid, { limit = 200 } = {}) {
    const state = await this.open(groupJid);
    return this.rows(state, `
      SELECT id,target_jid,type,scope,reason,actor_jid,actor_owner,source,created_at,expires_at FROM moderation_rules
      WHERE active=1 AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC LIMIT ?
    `, [this.now(), limit]);
  }

  async listWarnings(groupJid, { limit = 100 } = {}) {
    const state = await this.open(groupJid);
    return this.rows(state, 'SELECT id,target_jid,actor_jid,reason,message,created_at FROM warnings ORDER BY created_at DESC LIMIT ?', [limit]);
  }

  /** Nombre guardado del grupo. No crea una base nueva si nunca hubo una. */
  async savedSubject(groupJid) {
    if (!this.groups.has(String(groupJid)) && !fs.existsSync(this.fileFor(groupJid))) return null;
    const state = await this.open(groupJid);
    return this.one(state, 'SELECT subject FROM group_info WHERE jid=?', [groupJid])?.subject || null;
  }

  hasData(groupJid) { return this.groups.has(String(groupJid)) || fs.existsSync(this.fileFor(groupJid)); }

  /** Vuelca a disco lo pendiente de todas las bases abiertas. */
  flushAll() { for (const state of this.groups.values()) if (state.db && state.saver.dirty) state.saver.flushSync(); }

  async listMembers(groupJid) { const state = await this.open(groupJid); return this.rows(state, 'SELECT * FROM members ORDER BY COALESCE(notify,name,phone,jid)'); }
  async listPairs(groupJid) { const state = await this.open(groupJid); return this.rows(state, 'SELECT * FROM couples WHERE active=1 ORDER BY created_at'); }

  /** Cada base se cierra por separado: si una falla, las demás se guardan igual. */
  close() {
    const errors = [];
    for (const state of this.groups.values()) {
      if (!state.db) continue;
      try { state.saver.close(); } catch (error) { errors.push(error); }
      try { state.db.close(); } catch {}
      state.db = null;
    }
    this.groups.clear();
    if (errors.length) throw errors[0];
  }
}

const groupDataStore = new GroupDataStore();

module.exports = { GroupDataStore, groupDataStore, DEFAULT_ROOT, memberId };
