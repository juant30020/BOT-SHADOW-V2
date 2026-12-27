'use strict';

// Identidad única por persona. WhatsApp entrega a la misma persona como teléfono
// (573…@s.whatsapp.net) o como identificador oculto (193…@lid), y el nombre visible solo
// llega con sus mensajes o con la agenda. Este servicio une ambas formas, recuerda los
// nombres y es la única fuente que usan comandos, moderación, LA PURGA y panel.
const fs = require('fs');
const path = require('path');
const { IDENTITIES_FILE, AUTH_DIR } = require('../config/paths');
const { DeferredSaver } = require('../utils/persistence');

const MAX_RECORDS = 20_000;
const LID_MISS_TTL_MS = 5 * 60_000;

function cleanName(value) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!text || /@(?:s\.whatsapp\.net|c\.us|lid|g\.us)$/i.test(text)) return null;
  if (/^\+?[\d\s()-]{7,20}$/.test(text) || !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text)) return null;
  return text;
}

function digits(value) {
  return String(value ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

/** Clasifica cualquier identificador en teléfono o LID. */
function parseId(value) {
  const raw = String(value ?? '').trim();
  if (!raw || /@(?:g\.us|newsletter|broadcast)$/i.test(raw)) return {};
  const number = digits(raw);
  if (!number) return {};
  if (/@lid$|@hosted\.lid$/i.test(raw)) return { lid: number };
  if (raw.includes('@') && !/@(?:s\.whatsapp\.net|c\.us|hosted)$/i.test(raw)) return {};
  return number.length >= 7 && number.length <= 15 ? { phone: number } : {};
}

class IdentityService {
  constructor({ file = null, authDir = AUTH_DIR, now = () => Date.now(), saveDebounceMs = 5000 } = {}) {
    this.file = file;
    this.authDir = authDir;
    this.now = now;
    this.phones = new Map();
    this.lids = new Map();
    this.lidMisses = new Map();
    this.loadedFromDisk = false;
    this.saver = file ? new DeferredSaver({
      file,
      label: 'el directorio de identidades',
      debounceMs: saveDebounceMs,
      maxWaitMs: 30_000,
      serialize: () => JSON.stringify({ version: 1, people: this.list() }),
    }) : null;
    if (file) this.load();
  }

  load() {
    let data;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (error) {
      if (error.code !== 'ENOENT') {
        try { fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch {}
      }
      return;
    }
    this.loadedFromDisk = true;
    for (const person of Array.isArray(data?.people) ? data.people : []) this.merge(person, { touch: false });
  }

  records() { return [...new Set([...this.phones.values(), ...this.lids.values()])]; }

  list() {
    return this.records().sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, MAX_RECORDS)
      .map(({ phone, lid, pushName, savedName, at }) => ({ phone, lid, pushName, savedName, at }));
  }

  merge({ phone = null, lid = null, pushName = null, savedName = null, at = null }, { touch = true } = {}) {
    if (!phone && !lid) return null;
    const byPhone = phone ? this.phones.get(phone) : null;
    const byLid = lid ? this.lids.get(lid) : null;
    let record = byPhone || byLid;
    let changed = false;
    if (byPhone && byLid && byPhone !== byLid) {
      // Las dos formas estaban separadas y ahora se sabe que son la misma persona.
      const [newer, older] = (byPhone.at || 0) >= (byLid.at || 0) ? [byPhone, byLid] : [byLid, byPhone];
      byPhone.pushName = newer.pushName || older.pushName;
      byPhone.savedName = byPhone.savedName || byLid.savedName;
      record = byPhone;
      changed = true;
    }
    if (!record) { record = { phone: null, lid: null, pushName: null, savedName: null, at: 0 }; changed = true; }
    if (phone && record.phone !== phone) { record.phone = phone; changed = true; }
    if (lid && record.lid !== lid) { record.lid = lid; changed = true; }
    const push = cleanName(pushName);
    if (push && record.pushName !== push) { record.pushName = push; changed = true; }
    const saved = cleanName(savedName);
    if (saved && record.savedName !== saved) { record.savedName = saved; changed = true; }
    if (changed) record.at = at || this.now();
    if (record.phone) this.phones.set(record.phone, record);
    if (record.lid) this.lids.set(record.lid, record);
    if (changed && touch) this.saver?.schedule();
    return record;
  }

  /** Aprende de cualquier forma conocida: participante de grupo, contacto o clave de mensaje. */
  learn(source = {}) {
    let phone = null;
    let lid = null;
    for (const value of [source.jid, source.id, source.phoneNumber, source.phone_number, source.phone, source.pn, source.lid, source.alt]) {
      if (!value) continue;
      const parsed = parseId(value === source.lid && !String(value).includes('@') ? `${value}@lid` : value);
      phone = phone || parsed.phone || null;
      lid = lid || parsed.lid || null;
    }
    return this.merge({
      phone, lid,
      pushName: source.pushName || source.notify || source.verifiedName || null,
      savedName: source.savedName || source.name || null,
    });
  }

  learnMessage(message) {
    const key = message?.key || {};
    if (key.fromMe) return null;
    const chat = String(key.remoteJid || '');
    const inGroup = chat.endsWith('@g.us');
    return this.learn({
      jid: inGroup ? key.participant : chat,
      alt: inGroup ? (key.participantAlt || key.participantPn) : (key.remoteJidAlt || key.senderPn),
      pushName: message.pushName || message.verifiedBizName,
    });
  }

  phoneFromAuth(lid) {
    if (!this.authDir) return null;
    const miss = this.lidMisses.get(lid);
    if (miss && this.now() - miss < LID_MISS_TTL_MS) return null;
    try {
      const phone = digits(JSON.parse(fs.readFileSync(path.join(this.authDir, `lid-mapping-${lid}_reverse.json`), 'utf8')));
      if (phone) return phone;
    } catch {}
    if (this.lidMisses.size > 5000) this.lidMisses.clear();
    this.lidMisses.set(lid, this.now());
    return null;
  }

  find(value) {
    const { phone, lid } = parseId(typeof value === 'object' && value ? value.id || value.jid : value);
    if (phone) return this.phones.get(phone) || { phone, lid: null, pushName: null, savedName: null };
    if (!lid) return null;
    const known = this.lids.get(lid);
    if (known?.phone) return known;
    const mapped = this.phoneFromAuth(lid);
    if (mapped) return this.merge({ phone: mapped, lid });
    return known || { phone: null, lid, pushName: null, savedName: null };
  }

  phoneOf(value) { return this.find(value)?.phone || null; }

  /** Todos los JID con los que puede aparecer la persona, el recibido primero. */
  idsOf(value) {
    const raw = typeof value === 'object' && value ? value.id || value.jid : value;
    if (!raw) return [];
    const base = String(raw).replace(/:\d+@/, '@');
    const person = this.find(base);
    return [...new Set([
      base,
      person?.phone ? `${person.phone}@s.whatsapp.net` : null,
      person?.lid ? `${person.lid}@lid` : null,
    ].filter(Boolean))];
  }

  same(a, b) {
    const other = new Set(this.idsOf(b));
    return this.idsOf(a).some(id => other.has(id));
  }

  /** Nombre publicable en un grupo: el que la persona eligió, nunca el de la agenda privada. */
  publicName(value, fallback = null) {
    const person = this.find(value);
    return person?.pushName || (person?.phone ? `+${person.phone}` : fallback);
  }

  /** Nombre para el panel del propietario. */
  panelName(value) {
    const person = this.find(value);
    return person?.savedName || person?.pushName || null;
  }

  stats() {
    const all = this.records();
    return {
      people: all.length,
      named: all.filter(p => p.pushName || p.savedName).length,
      linked: all.filter(p => p.phone && p.lid).length,
    };
  }

  close() { this.saver?.close(); }
}

const identity = new IdentityService({ file: IDENTITIES_FILE });

module.exports = { IdentityService, identity, parseId, cleanName, digits };
