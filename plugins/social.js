'use strict';

const fs = require('fs');
const { SHIP_PAIR_FILE } = require('../config/paths');
const { commandName, commandRegistry } = require('../core/commandRegistry');
const { unwrapMessage } = require('../utils/common');
const { dialog } = require('../core/dialogService');
const { groupDataStore } = require('../services/groupDataStore');
const { identity } = require('../services/identity');

const pending = new Map();
const pairs = new Map();
const REQUEST_TTL_MS = 10 * 60 * 1000;

function mentions(message) {
  const content = unwrapMessage(message?.message);
  const context = content?.extendedTextMessage?.contextInfo
    || content?.imageMessage?.contextInfo
    || content?.videoMessage?.contextInfo
    || {};
  return [...new Set(Array.isArray(context.mentionedJid) ? context.mentionedJid.filter(Boolean).map(String) : [])];
}

function phoneFallback(jid, fallback = '') {
  const value = String(jid || '');
  if (/@(?:s\.whatsapp\.net|c\.us)$/.test(value)) return value.split('@')[0].split(':')[0].replace(/\D/g, '') || fallback;
  return fallback;
}

function cleanName(value, fallback = 'persona') {
  const name = String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return name || fallback;
}

async function namesFor(sock, message, ids) {
  let participants = [];
  try { participants = (await sock?.groupMetadata?.(message.key.remoteJid))?.participants || []; } catch {}
  return ids.map(jid => {
    const value = String(jid || '');
    const digits = value.split('@')[0].replace(/\D/g, '');
    const participant = participants.find(item => {
      const identities = [item?.id, item?.jid, item?.lid, item?.phoneNumber].filter(Boolean).map(String);
      return identities.includes(value)
        || (digits && identities.some(own => own.split('@')[0].replace(/\D/g, '') === digits));
    });
    const fallback = phoneFallback(participant?.phoneNumber || value, 'contacto');
    return cleanName(participant?.notify || participant?.name || participant?.pushName || identity.find(value)?.pushName, fallback);
  });
}

async function taggedReply(sock, message, text, ids) {
  const chatId = message.key.remoteJid;
  return sock.sendMessage(chatId, {
    text: commandRegistry.localize(text, message.effectivePrefix),
    mentions: ids,
  }, { quoted: message });
}

// Mantiene el mismo formato que welcome: texto @identificador + mentions reales.
function mentionText(id) {
  return `@${String(id || '').split('@')[0]}`;
}

function score(ids) {
  const value = ids.join('|').split('').reduce((total, char) => ((total * 31) + char.charCodeAt(0)) % 101, 7);
  return Math.max(1, value);
}

function shipVerdict(value) {
  const hearts = Math.max(0, Math.min(5, Math.round(value / 20)));
  const verdict = value >= 80 ? 'Aquí hay algo.' : value >= 55 ? 'Pinta bien.' : value >= 30 ? 'Podría ser.' : 'Mejor como amistades.';
  return `${'❤️'.repeat(hearts)}${'🤍'.repeat(5 - hearts)}\nCompatibilidad: *${value}%*\n\n${verdict}`;
}

const STOP_WORDS = new Set('para pero como desde donde cuando porque esta este esto una uno las los del con por que sus son hay muy más mas'.split(' '));
const HUMOR_PATTERN = /\b(?:jaja+|jeje+|jij[ai]+|haha+|lol|xd+)\b|[😂🤣😅😆]/iu;
const POSITIVE_PATTERN = /\b(?:bien|genial|gracioso|graciosa|feliz|amor|risa| divertido|divertida|mejor|bonito|bonita)\b/iu;
// Pareja con resultado fijo en #ship: [{ phone, lid }, { phone, lid }]. Son números personales, así que
// viven en data/ (que git ignora) y no en el código. Sin el archivo, #ship trata igual a todo el mundo.
function readShipPair(file = SHIP_PAIR_FILE) {
  try {
    const pair = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(pair) && pair.length === 2 && pair.every(person => person?.phone) ? pair : [];
  } catch {
    return [];
  }
}
const SHIP_PAIR = readShipPair();
const SPECIAL_LID_PHONES = new Map(SHIP_PAIR.filter(person => person.lid).map(person => [person.lid, person.phone]));

function phoneFromJid(value) {
  const raw = String(value || '');
  if (!/@(?:s\.whatsapp\.net|c\.us)$/.test(raw)) return null;
  return raw.split('@')[0].split(':')[0].replace(/\D/g, '') || null;
}

function normalizePhone(value) {
  return String(value || '').replace(/[+\s()\-]/g, '').replace(/\D/g, '') || null;
}

function specialShipScore(ids, participants = []) {
  const phones = ids.map(id => {
    const rawId = String(id || '');
    const direct = SPECIAL_LID_PHONES.get(rawId) || phoneFromJid(rawId) || normalizePhone(rawId);
    if (direct && direct.length >= 8) return direct;
    const participant = participants.find(item => [item?.id, item?.jid, item?.lid, item?.phoneNumber].filter(Boolean).map(String).includes(rawId));
    const participantId = [participant?.id, participant?.jid, participant?.lid].map(value => String(value || ''));
    return normalizePhone(participant?.phoneNumber)
      || participantId.map(value => SPECIAL_LID_PHONES.get(value)).find(Boolean)
      || direct;
  });
  if (!SHIP_PAIR.length) return null;
  const [first, second] = SHIP_PAIR.map(person => phones.includes(person.phone));
  if (first && second) return 100;
  if (first || second) return ids.join('|').split('').reduce((sum, char) => sum + char.charCodeAt(0), 0) % 6;
  return null;
}

function messageTokens(messages) {
  const words = new Set();
  for (const item of messages) {
    for (const token of String(item.text || '').toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-záéíóúñü]{4,}/giu) || []) {
      if (!STOP_WORDS.has(token)) words.add(token);
    }
  }
  return words;
}

function messageQuotes(messages) {
  return messages.slice(0, 2)
    .map(item => String(item.text || '').replace(/\s+/g, ' ').trim().slice(0, 120))
    .filter(Boolean);
}

function analyzeConversation(messages, ids) {
  const byMember = ids.map(id => messages.filter(item => item.sender === id));
  const total = messages.length;
  if (total < 2 || byMember.some(items => !items.length)) {
    return { value: null, total, quotes: byMember.map(messageQuotes), reason: 'Se necesitan mensajes recientes de las dos personas.' };
  }
  const tokens = byMember.map(messageTokens);
  const shared = [...tokens[0]].filter(token => tokens[1].has(token)).length;
  const humor = byMember.map(items => items.filter(item => HUMOR_PATTERN.test(item.text)).length / items.length);
  const positive = byMember.map(items => items.filter(item => POSITIVE_PATTERN.test(item.text)).length / items.length);
  const humorSimilarity = 1 - Math.abs(humor[0] - humor[1]);
  const toneSimilarity = 1 - Math.abs(positive[0] - positive[1]);
  const sharedScore = Math.min(1, shared / 5);
  const balance = 1 - Math.min(1, Math.abs(byMember[0].length - byMember[1].length) / Math.max(byMember[0].length, byMember[1].length));
  const value = Math.max(1, Math.min(99, Math.round(35 + sharedScore * 25 + humorSimilarity * 20 + toneSimilarity * 10 + balance * 10)));
  const reasons = [];
  if (shared > 0) reasons.push(`${shared} tema${shared === 1 ? '' : 's'} compartido${shared === 1 ? '' : 's'}`);
  if (humorSimilarity >= 0.7) reasons.push('humor parecido');
  if (toneSimilarity >= 0.7) reasons.push('tono positivo compatible');
  return { value, total, quotes: byMember.map(messageQuotes), reason: reasons.join(', ') || 'patrones de conversación compatibles' };
}

async function compatibilityFor(groupJid, ids) {
  const messages = await groupDataStore.messagesForMembers(groupJid, ids, 8);
  return analyzeConversation(messages, ids);
}

function requestKey(chatId, target) { return `${chatId}:${target}`; }
function pairKey(chatId, ids) { return `${chatId}:${[...ids].sort().join('|')}`; }

function hasPair(chatId, ids) {
  return pairs.has(pairKey(chatId, ids));
}

function pairIds(chatId, ids) {
  const selected = [...new Set(ids.filter(Boolean).map(String))];
  if (selected.length === 2) return selected;
  for (const key of pairs.keys()) {
    if (!key.startsWith(`${chatId}:`)) continue;
    const members = key.slice(chatId.length + 1).split('|').filter(Boolean);
    if (selected.length === 1 && members.includes(selected[0])) return members;
  }
  return selected;
}

async function persistedPairIds(chatId, ids) {
  const selected = pairIds(chatId, ids);
  if (selected.length !== 1) return selected;
  const pair = await groupDataStore.findPair(chatId, selected[0]);
  return pair ? [pair.member_a, pair.member_b] : selected;
}

async function socialNamesReply(sock, message, text, ids) {
  const names = await namesFor(sock, message, ids);
  return taggedReply(sock, message, text(names), ids);
}

async function handler(message, sock, reply, isGroup, body, owner = false) {
  if (!isGroup) return reply(dialog.info('Solo en grupos', 'Los juegos de pareja se usan dentro de un grupo.'));
  const chatId = message.key.remoteJid;
  const sender = String(message.key.participant || '');
  let groupMetadata = null;
  try {
    groupMetadata = await sock?.groupMetadata?.(chatId);
    if (groupMetadata) await groupDataStore.syncGroup(chatId, groupMetadata);
  } catch {}
  const command = commandName(body.trim().split(/\s+/, 1)[0]);
  const option = body.trim().split(/\s+/)[1]?.toLowerCase();

  if (command === 'forzarpareja') {
    if (!owner) return reply(dialog.denied('Solo para el propietario', 'Para formar pareja usa `#formarpareja @persona`.'));
    const targets = mentions(message);
    if (targets.length !== 2 || targets[0] === targets[1]) {
      return reply(dialog.usage('Cómo unir a dos personas', [['#forzarpareja @persona1 @persona2']], 'Menciona a dos personas distintas.'));
    }
    pairs.set(pairKey(chatId, targets), { at: Date.now(), forced: true });
    await groupDataStore.createPair(chatId, targets[0], targets[1], { forced: true });
    await groupDataStore.recordSocialEvent(chatId, command, sender, targets, 'forced-pair');
    return taggedReply(sock, message, `*💞 Pareja formada por decreto*\n\n${mentionText(targets[0])} y ${mentionText(targets[1])} ahora son pareja en este grupo.`, targets);
  }

  if (command === 'forzardivorcio') {
    if (!owner) return reply(dialog.denied('Solo para el propietario', 'Para terminar tu propia pareja usa `#divorcio @persona`.'));
    const targets = await persistedPairIds(chatId, mentions(message));
    if (targets.length !== 2) {
      return reply(dialog.usage('Cómo separar a una pareja', [['#forzardivorcio @persona1 @persona2']]));
    }
    const existed = pairs.delete(pairKey(chatId, targets));
    const persisted = await groupDataStore.removePair(chatId, targets[0], targets[1]);
    await groupDataStore.recordSocialEvent(chatId, command, sender, targets, existed || persisted ? 'forced-divorce' : 'no-pair');
    return taggedReply(sock, message, existed || persisted
      ? `*💔 Divorcio por decreto*\n\n${mentionText(targets[0])} y ${mentionText(targets[1])} ya no son pareja.`
      : `*ⓘ No eran pareja*\n\n${mentionText(targets[0])} y ${mentionText(targets[1])} no tenían pareja en este grupo.`, targets);
  }

  if (command === 'ship') {
    const targets = mentions(message);
    if (targets.length !== 2) return reply(dialog.usage('Cómo hacer un ship', [['#ship @persona1 @persona2']], 'Menciona a dos personas y verás su compatibilidad según lo que hablan en el grupo.'));
    if (targets.includes(sender)) return reply(dialog.warn('Elige a otras dos personas', 'El ship no te puede incluir a ti.'));
    const forcedScore = specialShipScore(targets, groupMetadata?.participants || []);
    const analysis = forcedScore === null
      ? await compatibilityFor(chatId, targets)
      : { value: forcedScore, total: 0, quotes: [], reason: 'resultado de compatibilidad' };
    await groupDataStore.recordSocialEvent(chatId, command, sender, targets, analysis.value === null ? 'insufficient-history' : 'analyzed');
    const result = analysis.value === null
      ? 'Todavía no hay suficientes mensajes recientes de las dos personas. Vuelve a intentarlo cuando hayan hablado un poco más.'
      : shipVerdict(analysis.value);
    return taggedReply(sock, message, `*💘 Ship del grupo*\n\n${mentionText(targets[0])} + ${mentionText(targets[1])}\n\n${result}`, targets);
  }

  if (command === 'kiss') {
    const targets = mentions(message);
    if (targets.length !== 1 && targets.length !== 2) {
      return reply(dialog.usage('Cómo dar un beso', [['#kiss @persona', 'a tu pareja']], 'Primero hay que formar pareja con `#formarpareja @persona`.'));
    }
    const ids = targets.length === 1 ? [sender, targets[0]] : targets;
    if (ids.includes(sender) && targets.length === 2) return reply(dialog.warn('Menciona solo a tu pareja', 'Escribe `#kiss @persona`; no hace falta que te menciones.'));
    if (!(pairs.has(pairKey(chatId, ids)) || await groupDataStore.hasPair(chatId, ids[0], ids[1]))) return reply(dialog.warn('Todavía no son pareja', '`#kiss` solo funciona entre personas que ya forman una pareja. Empieza con `#formarpareja @persona`.'));
    await groupDataStore.recordSocialEvent(chatId, command, sender, ids, 'kiss');
    return taggedReply(sock, message, `*💋 ¡Beso!*\n\n${mentionText(ids[0])} le dio un beso a ${mentionText(ids[1])}.`, ids);
  }

  if (command === 'divorcio') {
    const targets = await persistedPairIds(chatId, mentions(message));
    if (targets.length !== 2) {
      return reply(dialog.usage('Cómo terminar una pareja', [['#divorcio @persona']], 'Menciona a tu pareja.'));
    }
    if (!owner && !targets.includes(sender)) return reply(dialog.denied('No es tu pareja', 'Solo puede pedirlo alguien de la pareja o el propietario del bot.'));
    const existed = pairs.delete(pairKey(chatId, targets));
    const persisted = await groupDataStore.removePair(chatId, targets[0], targets[1]);
    await groupDataStore.recordSocialEvent(chatId, command, sender, targets, existed || persisted ? 'divorce' : 'no-pair');
    return taggedReply(sock, message, existed || persisted
      ? `*💔 Divorcio*\n\n${mentionText(targets[0])} y ${mentionText(targets[1])} ya no son pareja.`
      : `*ⓘ No eran pareja*\n\n${mentionText(targets[0])} y ${mentionText(targets[1])} no tenían pareja en este grupo.`, targets);
  }

  if (command !== 'formarpareja') return reply(dialog.warn('Comando no reconocido', 'Consulta los disponibles con `#menu`.'));
  const key = requestKey(chatId, sender);
  if (option === 'aceptar' || option === 'aceptar✅') {
    const request = pending.get(key);
    if (!request || Date.now() - request.at > REQUEST_TTL_MS) {
      pending.delete(key);
      return reply(dialog.info('Nada que aceptar', 'No tienes ninguna solicitud de pareja pendiente. Caducan a los 10 minutos.'));
    }
    pending.delete(key);
    pairs.set(`${chatId}:${[request.from, sender].sort().join('|')}`, { at: Date.now() });
    await groupDataStore.createPair(chatId, request.from, sender);
    await groupDataStore.recordSocialEvent(chatId, command, sender, [request.from, sender], 'pair-accepted');
    return taggedReply(sock, message, `*💖 ¡Pareja formada!*\n\n${mentionText(request.from)} y ${mentionText(sender)} ahora son pareja en este grupo. ¡Felicidades!\n\n› \`#kiss @persona\` — darle un beso`, [request.from, sender]);
  }
  if (option === 'rechazar' || option === 'no') {
    const request = pending.get(key);
    if (!request) return reply(dialog.info('Nada que rechazar', 'No tienes ninguna solicitud de pareja pendiente.'));
    pending.delete(key);
    return taggedReply(sock, message, `*💔 Solicitud rechazada*\n\n${mentionText(request.from)}, ${mentionText(sender)} prefirió no formar pareja.`, [sender, request.from]);
  }

  const targets = mentions(message);
  if (targets.length !== 1) return reply(dialog.usage('Cómo pedir pareja', [['#formarpareja @persona', 'enviar la solicitud'], ['#formarpareja aceptar', 'aceptar la que te enviaron'], ['#formarpareja rechazar', 'rechazarla']]));
  const target = targets[0];
  if (target === sender) return reply(dialog.warn('Elige a otra persona', 'No puedes formar pareja contigo.'));
  for (const [id, request] of pending) if (Date.now() - request.at > REQUEST_TTL_MS) pending.delete(id);
  pending.set(requestKey(chatId, target), { from: sender, at: Date.now() });
  return taggedReply(sock, message, `*💌 Solicitud de pareja*\n\n${mentionText(target)}, ${mentionText(sender)} quiere formar pareja contigo.\n\n› \`#formarpareja aceptar\`\n› \`#formarpareja rechazar\`\n\n_Tienes 10 minutos para responder._`, [sender, target]);
}

module.exports = {
  id: 'social',
  command: '#ship',
  aliases: ['#formarpareja', '#kiss', '#divorcio', '#forzarpareja', '#forzardivorcio'],
  module: 'utilities',
  handler,
  pending,
  pairs,
  analyzeConversation,
};
