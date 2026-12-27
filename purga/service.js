'use strict';

const { PurgaStore } = require('./store');
const { choose } = require('./messages');
const { identity } = require('../services/identity');
const logger = require('../utils/logger');

const DAY = 24 * 60 * 60 * 1000;
const NOTICES = [
  ['18h', 18 * 60 * 60 * 1000], ['12h', 12 * 60 * 60 * 1000], ['6h', 6 * 60 * 60 * 1000],
  ['1h', 60 * 60 * 1000], ['30m', 30 * 60 * 1000], ['10m', 10 * 60 * 1000], ['1m', 60 * 1000],
];
const LATE_NOTICE_MS = 15 * 60 * 1000;
// Tiempo durante el que se reintenta entregar el informe final antes de cerrar sin él.
const FINISH_RETRY_MS = 60 * 60 * 1000;

const duration = ms => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
  return `${h}h ${m}m ${sec}s`;
};

class PurgaService {
  constructor({ store = new PurgaStore(), now = () => Date.now() } = {}) {
    this.store = store; this.now = now; this.sock = null; this.timer = null; this.online = null;
  }
  async init() { await this.store.open(); if (!this.timer) { this.timer = setInterval(() => this.tick().catch(error => logger.warn(`[purga] Revisión periódica fallida: ${error.message}`)), 30000); this.timer.unref?.(); } return this; }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.sock = null;
    this.store.close();
  }
  async setSocket(sock) { this.sock = sock || this.sock; await this.init(); }
  groups() { return this.store.getGroups(); }
  link(role, jid) { this.store.setGroup(role, jid, this.now()); return this.groups(); }
  active() { return this.store.getActive(); }
  latest() { return this.store.getLatest(); }
  async start(owner, sock) {
    await this.setSocket(sock);
    if (this.active()) throw new Error('Ya hay una ronda en marcha. Mira cómo va con `#purga estado`.');
    const groups = this.groups();
    if (!groups.principal?.jid || !groups.admin?.jid) throw new Error('Faltan grupos por vincular. Escribe purga vincular principal en el grupo de la ronda y purga vincular admin en el de los informes.');
    const metadata = await sock.groupMetadata(groups.principal.jid);
    const participants = (metadata.participants || []).filter(p => p?.id).map(p => { identity.learn(p); return { id: String(p.id).replace(/:\d+@/, '@'), admin: !!p.admin }; });
    if (!participants.length) throw new Error('No pude leer los participantes del grupo principal. Inténtalo de nuevo en un minuto.');
    const startedAt = this.now();
    const event = this.store.createEvent({ principalJid: groups.principal.jid, adminJid: groups.admin.jid, owner, startedAt, endsAt: startedAt + DAY, participants });
    await this.send(event.principal_jid, `${choose('start', startedAt)}\n\n✍️ *Qué hacer:* escribe al menos un mensaje en este grupo.\n⏱️ *Tiempo:* 24 horas.`);
    await this.send(event.admin_jid, `[ LA PURGA / RONDA ${event.id} INICIADA ]\n\n› Participantes: ${participants.length}\n› Termina en: 24 horas`);
    return event;
  }
  async observe(message, sock, source = 'live') {
    await this.setSocket(sock);
    const event = this.active();
    if (!event || message?.key?.fromMe || message?.key?.remoteJid !== event.principal_jid || !message?.message) return false;
    const at = Number(typeof message.messageTimestamp?.toNumber === 'function' ? message.messageTimestamp.toNumber() : message.messageTimestamp) * 1000 || this.now();
    if (at < event.started_at || at > event.ends_at) return false;
    const sender = message.key.participant || message.key.remoteJid;
    return this.store.markActivity(event.id, this.memberJid(event.id, [sender, message.key.participantAlt, message.key.senderPn]), message.key.id, at, source);
  }
  /** La lista se congeló con teléfono o con LID; busca a la persona por cualquiera de los dos. */
  memberJid(eventId, candidates) {
    const ids = [...new Set(candidates.filter(Boolean).flatMap(id => identity.idsOf(id)))];
    return ids.find(id => this.store.hasMember(eventId, id)) || ids[0];
  }
  async disconnected() { this.online = false; await this.init(); const event = this.active(); if (event) this.store.startGap(event.id, this.now()); }
  async connected(sock) { this.online = true; await this.setSocket(sock); const event = this.active(); if (event) this.store.endGaps(event.id, this.now()); await this.tick(); }
  async tick() {
    const event = this.active();
    if (!event || !this.sock || this.online === false) return;
    const now = this.now();
    if (now >= event.ends_at) return this.finish(true);
    for (const [key, remaining] of NOTICES) {
      const due = event.ends_at - remaining;
      if (now < due || this.store.notice(event.id, key)) continue;
      if (now - due > LATE_NOTICE_MS) {
        this.store.markNotice(event.id, key, 'omitted-late', now);
        this.store.log(event.id, 'aviso_omitido', key, now);
        continue;
      }
      this.store.markNotice(event.id, key, 'sent', now);
      try { await this.send(event.principal_jid, `${choose('reminder', now)}\n\n✍️ Si aún no has escrito aquí, envía un mensaje.\n⏱️ Quedan ${duration(event.ends_at - now)}.`); } catch (error) { this.store.log(event.id, 'error_aviso', `${key}: ${error.message}`, now); }
    }
  }
  quality(event, now = this.now()) {
    const gaps = this.store.gaps(event.id, now);
    const seconds = Math.round(gaps.reduce((total, gap) => total + gap.seconds, 0));
    return { gaps: gaps.length, seconds, label: gaps.length ? `El bot estuvo desconectado ${gaps.length} ${gaps.length === 1 ? 'vez' : 'veces'} (${duration(seconds * 1000)} en total): puede faltar algún mensaje.` : 'El bot estuvo conectado todo el tiempo.' };
  }
  report(event = this.active()) {
    if (!event) throw new Error('No hay una ronda activa o disponible.');
    const stats = this.store.summary(event.id);
    const total = Number(stats.total || 0); const saved = Number(stats.saved || 0); const inactive = Number(stats.inactive || 0); const excluded = Number(stats.excluded || 0);
    return { event, total, saved, inactive, excluded, adminMessages: Number(stats.admin_messages || 0), survival: total ? Math.round((saved / total) * 100) : 0, quality: this.quality(event) };
  }
  publicReport(event = this.active()) {
    const report = this.report(event);
    return `${choose('public', this.now())}\n\n› Participantes: ${report.total}\n› Escribieron: ${report.saved}\n› No escribieron: ${report.inactive}\n› Supervivencia: ${report.survival}%\n\n_${report.quality.label}_`;
  }
  privateReport(event = this.active()) {
    const report = this.report(event);
    return `[ INFORME PRIVADO / RONDA ${report.event.id} ]\n\n› Estado: ${{ active: 'en marcha', finished: 'terminada', cancelled: 'cancelada' }[report.event.status] || report.event.status}\n› Tiempo: ${duration(Math.min(this.now(), report.event.finalized_at || Infinity) - report.event.started_at)}\n\n› Participantes: ${report.total}\n› Escribieron: ${report.saved}\n› No escribieron: ${report.inactive}\n› Excluidos: ${report.excluded}\n› Supervivencia: ${report.survival}%\n› Mensajes de administradores: ${report.adminMessages}\n\n_${report.quality.label}_`;
  }
  list(event, kind) {
    if (!event) throw new Error('No hay ninguna ronda en marcha.');
    const where = kind === 'saved' ? 'active_at IS NOT NULL AND excluded_at IS NULL' : kind === 'excluded' ? 'excluded_at IS NOT NULL' : 'active_at IS NULL AND excluded_at IS NULL';
    const people = this.store.members(event.id, where);
    const title = kind === 'saved' ? 'SALVADOS' : kind === 'excluded' ? 'EXCLUIDOS' : 'SIN ACTIVIDAD REGISTRADA';
    const lines = people.map((person, index) => `${index + 1}. ${this.personLabel(person.jid)} — ${person.messages} ${Number(person.messages) === 1 ? 'mensaje' : 'mensajes'}`);
    return `[ ${title} / REVISIÓN PRIVADA ]\n\n${lines.length ? lines.join('\n') : 'Nadie.'}\n\n_Lista privada: no la reenvíes al grupo principal._`;
  }
  personLabel(jid) {
    const person = identity.find(jid);
    const number = person?.phone || jid.replace(/@.+$/, '');
    return person?.pushName ? `${person.pushName} (${number})` : number;
  }
  async exclude(jid, reason = 'Exclusión autorizada') {
    const event = this.active(); if (!event) throw new Error('No hay ninguna ronda en marcha.');
    if (!this.store.exclude(event.id, this.memberJid(event.id, [jid]), reason, this.now())) throw new Error('Esa persona no estaba en el grupo al empezar la ronda, o ya la habías excluido.');
    this.store.log(event.id, 'exclusion', jid, this.now());
    return event;
  }
  async manualNotice(scope, text) {
    const event = this.active(); if (!event) throw new Error('No hay ninguna ronda en marcha.');
    const jid = scope === 'private' ? event.admin_jid : event.principal_jid;
    await this.send(jid, text || choose('manual', this.now()));
  }
  async cancel() {
    const event = this.active(); if (!event) throw new Error('No hay ninguna ronda en marcha.');
    this.store.finish(event.id, 'cancelled', this.now());
    await this.send(event.principal_jid, choose('cancel', this.now()));
    await this.send(event.admin_jid, `[ LA PURGA / RONDA ${event.id} CANCELADA ]\n\n${this.privateReport({ ...event, status: 'cancelled' })}`);
    return event;
  }
  async finish(automatic = false) {
    const event = this.active(); if (!event) throw new Error('No hay ninguna ronda en marcha.');
    const now = this.now();
    const final = { ...event, status: 'finished', finalized_at: now };
    // Cada informe queda anotado al entregarse: un corte a mitad no lo pierde ni lo repite.
    const reports = [
      ['informe-publico', event.principal_jid, () => `${choose('finish', now)}\n\n${this.publicReport(final)}`],
      ['informe-privado', event.admin_jid, () => `${this.privateReport(final)}\n\n${this.list(final, 'inactive')}\n\n${automatic ? 'Terminó a su hora.' : 'La cerró el propietario antes de tiempo.'}`],
    ];
    const failures = [];
    for (const [key, jid, text] of reports) {
      if (this.store.notice(event.id, key)?.status === 'sent') continue;
      try {
        await this.send(jid, text());
        this.store.markNotice(event.id, key, 'sent', now);
      } catch (error) { failures.push(`${key}: ${error.message}`); }
    }
    if (failures.length && automatic && now < event.ends_at + FINISH_RETRY_MS) {
      throw new Error(`El informe final se reintentará. ${failures.join(' / ')}`);
    }
    this.store.finish(event.id, 'finished', now);
    if (failures.length) {
      this.store.log(event.id, 'error_informe', failures.join(' / '), now);
      if (!automatic) throw new Error('La ronda se cerró, pero no se pudo entregar todo el informe. Vuelve a enviarlo con el comando purga reporte.');
    }
    return final;
  }
  history(event = this.active()) { if (!event) throw new Error('No hay ninguna ronda en marcha.'); return this.store.history(event.id).map(row => `${new Date(row.at).toLocaleString('es-CO')}: ${row.action} — ${row.detail}`).join('\n') || 'Sin historial.'; }
  async send(jid, text) { if (!this.sock) throw new Error('WhatsApp no está conectado.'); return this.sock.sendMessage(jid, { text }); }
}

module.exports = { PurgaService, DAY, NOTICES, duration };
