'use strict';

const { identity } = require('../services/identity');

const DEFAULT_WARNING_MESSAGE = 'Por favor, respeta las reglas del grupo y evita repetir esta conducta.';

function cleanText(value, max = 500) {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function participantDisplayName(participant, fallbackJid = '') {
  // WhatsApp no envía nombres en la lista del grupo: el elegido por la persona llega con sus mensajes.
  const known = [participant?.id, participant?.jid, participant?.lid, participant?.phoneNumber, fallbackJid]
    .filter(Boolean).map(id => identity.find(id)).find(person => person?.pushName);
  for (const value of [participant?.notify, participant?.name, participant?.pushName, known?.pushName]) {
    const name = cleanText(value, 100);
    if (name && !/@(?:s\.whatsapp\.net|c\.us|lid|g\.us)$/i.test(name) && !/^\+?\d{8,15}$/.test(name)) {
      return name;
    }
  }
  const candidates = [
    participant?.phoneNumber,
    participant?.phone_number,
    participant?.id,
    participant?.jid,
    participant?.lid,
    fallbackJid,
  ];
  for (const candidate of candidates) {
    const value = String(candidate || '');
    if (!/@(?:s\.whatsapp\.net|c\.us)$/i.test(value) && !/^\+?\d{8,15}$/.test(value)) continue;
    const number = value.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (number.length >= 8 && number.length <= 15) return `+${number}`;
  }
  const phone = [participant?.id, participant?.lid, fallbackJid].filter(Boolean).map(id => identity.phoneOf(id)).find(Boolean);
  return phone ? `+${phone}` : 'número no disponible';
}

function parseWarningDetails(value) {
  const raw = String(value || '');
  const separator = raw.indexOf('|');
  const reason = cleanText(separator < 0 ? raw : raw.slice(0, separator));
  const message = cleanText(separator < 0 ? '' : raw.slice(separator + 1)) || DEFAULT_WARNING_MESSAGE;
  if (!reason) throw new Error('Falta el motivo de la advertencia.');
  if (separator >= 0 && !cleanText(raw.slice(separator + 1))) {
    throw new Error('Falta el mensaje de la advertencia después de `|`.');
  }
  return { reason, message };
}

function formatWarning({ targetJid, reason, message = DEFAULT_WARNING_MESSAGE, actor = 'la administración' }) {
  return [
    '*⚠️ Advertencia*',
    '',
    `👤 *Para:* @${String(targetJid || '').split('@')[0]}`,
    `🛡️ *De parte de:* ${cleanText(actor, 80)}`,
    `📌 *Motivo:* ${cleanText(reason) || 'No especificado'}`,
    `💬 *Mensaje:* ${cleanText(message) || DEFAULT_WARNING_MESSAGE}`,
  ].join('\n');
}

const DURATION_UNITS = { s: ['segundo', 'segundos'], m: ['minuto', 'minutos'], h: ['hora', 'horas'], d: ['día', 'días'], w: ['semana', 'semanas'] };

function durationText(value) {
  const match = String(value || '').toLowerCase().match(/^(\d+)([smhdw])$/);
  if (!match) return 'sin límite de tiempo';
  const [one, many] = DURATION_UNITS[match[2]];
  return `${Number(match[1])} ${Number(match[1]) === 1 ? one : many}`;
}

module.exports = {
  durationText,
  DEFAULT_WARNING_MESSAGE,
  cleanText,
  participantDisplayName,
  parseWarningDetails,
  formatWarning,
};
