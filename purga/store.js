'use strict';

const fs = require('fs');
const path = require('path');

const DB_FILE = path.join(__dirname, 'data', 'purga.sqlite');
let sqlPromise;

function loadSql() {
  // Build inline: SQLite/WASM sin binario nativo ni ruta externa, apto para Termux ARM64.
  if (!sqlPromise) sqlPromise = require('sql.js/dist/sql-wasm-inline.js')();
  return sqlPromise;
}

class PurgaStore {
  constructor(file = DB_FILE, { saveDebounceMs = 200 } = {}) {
    this.file = file;
    this.db = null;
    this.saveDebounceMs = saveDebounceMs;
    this.dirty = false;
    this.saveTimer = null;
  }

  async open() {
    if (this.db) return this;
    const SQL = await loadSql();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = fs.existsSync(this.file) ? new SQL.Database(fs.readFileSync(this.file)) : new SQL.Database();
    this.db.run('PRAGMA foreign_keys = ON');
    this.db.run(`CREATE TABLE IF NOT EXISTS groups (role TEXT PRIMARY KEY, jid TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, principal_jid TEXT NOT NULL, admin_jid TEXT NOT NULL, owner TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, finalized_at INTEGER);
      CREATE TABLE IF NOT EXISTS participants (event_id INTEGER NOT NULL, jid TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL, active_at INTEGER, messages INTEGER NOT NULL DEFAULT 0, excluded_at INTEGER, exclusion_reason TEXT, PRIMARY KEY(event_id, jid));
      CREATE TABLE IF NOT EXISTS message_ids (event_id INTEGER NOT NULL, message_id TEXT NOT NULL, seen_at INTEGER NOT NULL, source TEXT NOT NULL, PRIMARY KEY(event_id, message_id));
      CREATE TABLE IF NOT EXISTS notifications (event_id INTEGER NOT NULL, notice_key TEXT NOT NULL, sent_at INTEGER NOT NULL, status TEXT NOT NULL, PRIMARY KEY(event_id, notice_key));
      CREATE TABLE IF NOT EXISTS disconnects (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER);
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER, at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);`);
    this.save();
    return this;
  }

  save() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.db) return;
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, Buffer.from(this.db.export()));
    try { fs.renameSync(temp, this.file); } catch { fs.copyFileSync(temp, this.file); fs.unlinkSync(temp); }
    this.dirty = false;
  }

  flush() {
    if (this.dirty && this.db) this.save();
  }

  scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.dirty && this.db) this.save();
    }, this.saveDebounceMs);
    this.saveTimer.unref?.();
  }

  close() {
    this.flush();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  run(sql, params = [], { immediate = true } = {}) {
    this.db.run(sql, params);
    const changes = this.db.getRowsModified();
    if (immediate) this.save();
    else this.scheduleSave();
    return changes;
  }
  all(sql, params = []) { const stmt = this.db.prepare(sql); stmt.bind(params); const rows = []; while (stmt.step()) rows.push(stmt.getAsObject()); stmt.free(); return rows; }
  one(sql, params = []) { return this.all(sql, params)[0] || null; }
  log(eventId, action, detail, at = Date.now()) { this.run('INSERT INTO history(event_id, at, action, detail) VALUES(?,?,?,?)', [eventId || null, at, action, detail], { immediate: false }); }
  setGroup(role, jid, at = Date.now()) { this.run('INSERT OR REPLACE INTO groups(role,jid,updated_at) VALUES(?,?,?)', [role, jid, at]); }
  getGroups() { return Object.fromEntries(this.all('SELECT role,jid,updated_at FROM groups').map(row => [row.role, row])); }
  getActive() { return this.one("SELECT * FROM events WHERE status='active' ORDER BY id DESC LIMIT 1"); }
  getLatest() { return this.one('SELECT * FROM events ORDER BY id DESC LIMIT 1'); }
  getEvent(id) { return this.one('SELECT * FROM events WHERE id=?', [id]); }
  createEvent({ principalJid, adminJid, owner, startedAt, endsAt, participants }) {
    this.db.run('BEGIN TRANSACTION');
    try {
      this.db.run('INSERT INTO events(principal_jid,admin_jid,owner,status,started_at,ends_at) VALUES(?,?,?,?,?,?)', [principalJid, adminJid, owner, 'active', startedAt, endsAt]);
      const event = this.one('SELECT * FROM events ORDER BY id DESC LIMIT 1');
      for (const participant of participants) {
        this.db.run('INSERT INTO participants(event_id,jid,is_admin,joined_at) VALUES(?,?,?,?)', [event.id, participant.id, participant.admin ? 1 : 0, startedAt]);
      }
      this.db.run('INSERT INTO history(event_id, at, action, detail) VALUES(?,?,?,?)', [event.id, startedAt, 'inicio', `Participantes congelados: ${participants.length}`]);
      this.db.run('COMMIT');
      this.save();
      return event;
    } catch (error) {
      try { this.db.run('ROLLBACK'); } catch {}
      throw error;
    }
  }
  markActivity(eventId, jid, messageId, at, source) {
    if (!messageId || this.run('INSERT OR IGNORE INTO message_ids(event_id,message_id,seen_at,source) VALUES(?,?,?,?)', [eventId, messageId, at, source], { immediate: false }) === 0) return false;
    const member = this.one('SELECT * FROM participants WHERE event_id=? AND jid=?', [eventId, jid]);
    if (!member || member.excluded_at) return false;
    this.run('UPDATE participants SET messages=messages+1, active_at=COALESCE(active_at, ?) WHERE event_id=? AND jid=?', [at, eventId, jid], { immediate: false });
    return true;
  }
  exclude(eventId, jid, reason, at = Date.now()) { return this.run('UPDATE participants SET excluded_at=?, exclusion_reason=? WHERE event_id=? AND jid=? AND excluded_at IS NULL', [at, reason || 'Exclusión autorizada', eventId, jid]); }
  members(eventId, where = '1=1') { return this.all(`SELECT * FROM participants WHERE event_id=? AND ${where} ORDER BY jid`, [eventId]); }
  summary(eventId) {
    return this.one(`SELECT COUNT(*) total, SUM(CASE WHEN active_at IS NOT NULL AND excluded_at IS NULL THEN 1 ELSE 0 END) saved, SUM(CASE WHEN active_at IS NULL AND excluded_at IS NULL THEN 1 ELSE 0 END) inactive, SUM(CASE WHEN excluded_at IS NOT NULL THEN 1 ELSE 0 END) excluded, SUM(CASE WHEN is_admin=1 THEN messages ELSE 0 END) admin_messages FROM participants WHERE event_id=?`, [eventId]);
  }
  notice(eventId, key) { return this.one('SELECT * FROM notifications WHERE event_id=? AND notice_key=?', [eventId, key]); }
  markNotice(eventId, key, status, at = Date.now()) { this.run('INSERT OR REPLACE INTO notifications(event_id,notice_key,sent_at,status) VALUES(?,?,?,?)', [eventId, key, at, status]); }
  startGap(eventId, at = Date.now()) { if (!this.one('SELECT id FROM disconnects WHERE event_id=? AND ended_at IS NULL', [eventId])) this.run('INSERT INTO disconnects(event_id,started_at) VALUES(?,?)', [eventId, at]); }
  endGaps(eventId, at = Date.now()) { this.run('UPDATE disconnects SET ended_at=? WHERE event_id=? AND ended_at IS NULL', [at, eventId]); }
  gaps(eventId, now = Date.now()) { return this.all('SELECT * FROM disconnects WHERE event_id=? ORDER BY started_at', [eventId]).map(gap => ({ ...gap, seconds: Math.max(0, ((gap.ended_at || now) - gap.started_at) / 1000) })); }
  finish(eventId, status, at = Date.now()) { this.run('UPDATE events SET status=?, finalized_at=? WHERE id=? AND status=?', [status, at, eventId, 'active']); this.endGaps(eventId, at); this.log(eventId, status, 'Evento cerrado', at); }
  history(eventId, limit = 30) { return this.all('SELECT * FROM history WHERE event_id=? ORDER BY id DESC LIMIT ?', [eventId, limit]); }
}

module.exports = { PurgaStore, DB_FILE };
