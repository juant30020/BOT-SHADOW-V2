const fs = require('fs');
const path = require('path');
const { integrationStore } = require('./integration');
const { OWNERS_FILE, AUTH_DIR } = require('./paths');
const { identity } = require('../services/identity');

const cleanNumber = (n) => String(n || '').replace(/\D/g, '');

function loadSaved() {
  try {
    const list = JSON.parse(fs.readFileSync(OWNERS_FILE, 'utf8'));
    return Array.isArray(list) ? list.map(cleanNumber).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function uniqueNumbers(value) {
  return [...new Set(String(value || '').split(',').map(cleanNumber).filter(Boolean))];
}

function resolveOwnerCandidates({ central = null, env = '', saved = [] } = {}) {
  const candidates = [...new Set([
    central ? cleanNumber(central) : null,
    ...uniqueNumbers(env),
    ...saved.map(cleanNumber),
  ].filter(Boolean))];
  return {
    candidates,
    conflict: candidates.length > 1,
    owner: candidates.length === 1 ? candidates[0] : null,
  };
}

const saved = loadSaved();
const envNumbers = uniqueNumbers(process.env.OWNER_NUMBERS);
const central = integrationStore.get().identity?.ownerNumber
  ? cleanNumber(integrationStore.get().identity.ownerNumber)
  : null;
const resolvedOwners = resolveOwnerCandidates({ central, env: process.env.OWNER_NUMBERS, saved });
const candidates = resolvedOwners.candidates;
const OWNER_CONFLICT = resolvedOwners.conflict;
const OWNERS = resolvedOwners.owner ? [resolvedOwners.owner] : [];

if (candidates.length === 1 && central !== candidates[0]) {
  try {
    integrationStore.update(next => { next.identity.ownerNumber = candidates[0]; });
  } catch {}
}

function addOwner(number) {
  const n = cleanNumber(number);
  if (!n) throw new Error('Número de propietario inválido.');
  if (OWNER_CONFLICT) throw new Error('Existe ambigüedad entre propietarios; configura uno solo.');
  if (OWNERS.length && !OWNERS.includes(n)) throw new Error('Ya existe un propietario principal diferente.');
  OWNERS.push(n);
  integrationStore.update(next => { next.identity.ownerNumber = n; });
  if (!saved.includes(n)) {
    saved.push(n);
    fs.writeFileSync(OWNERS_FILE, JSON.stringify(saved, null, 2));
  }
}

function isOwner(senderId) {
  const normalized = cleanNumber(String(senderId || '').split('@')[0].split(':')[0]);
  return !!normalized && OWNERS.includes(normalized);
}

/** Número real detrás de un LID (WhatsApp oculta el número), según el mapeo que guarda Baileys. */
function phoneFromLid(jid, authDir = AUTH_DIR) {
  const s = String(jid || '');
  if (!s.endsWith('@lid')) return null;
  const lid = cleanNumber(s.split('@')[0].split(':')[0]);
  if (!lid) return null;
  // El directorio compartido evita releer el disco en cada mensaje.
  if (authDir === AUTH_DIR) return identity.phoneOf(`${lid}@lid`);
  try {
    return cleanNumber(JSON.parse(fs.readFileSync(path.join(authDir, `lid-mapping-${lid}_reverse.json`), 'utf8')));
  } catch {
    return null;
  }
}

/** Evaluador aislado de propietario único, reutilizable en pruebas sin leer la configuración viva. */
function createOwnerEvaluator({ central = null, env = '', saved = [], authDir = AUTH_DIR } = {}) {
  const resolved = resolveOwnerCandidates({ central, env, saved });
  const owners = resolved.owner ? [resolved.owner] : [];
  const checkOwner = (senderId) => {
    const normalized = cleanNumber(String(senderId || '').split('@')[0].split(':')[0]);
    return !!normalized && owners.includes(normalized);
  };
  const checkOwnerMessage = (key, senderId) => {
    const list = [senderId, key?.participantAlt, key?.remoteJidAlt, key?.senderPn, phoneFromLid(senderId, authDir)];
    return list.some((c) => c && checkOwner(c));
  };
  return {
    owners,
    conflict: resolved.conflict,
    candidates: resolved.candidates,
    isOwner: checkOwner,
    isOwnerMessage: checkOwnerMessage,
  };
}

/**
 * ¿El mensaje es de un dueño? Revisa el remitente, su JID alterno (número real cuando
 * WhatsApp manda un LID) y, si hace falta, el mapeo LID → número de la sesión.
 */
function isOwnerMessage(key, senderId) {
  const candidates = [senderId, key?.participantAlt, key?.remoteJidAlt, key?.senderPn, phoneFromLid(senderId)];
  return candidates.some((c) => c && isOwner(c));
}

function isOwnerNumberMessage(key, senderId, number) {
  const expected = cleanNumber(number);
  if (!expected) return false;
  const candidates = [senderId, key?.participantAlt, key?.remoteJidAlt, key?.senderPn, phoneFromLid(senderId)];
  return candidates.some((candidate) => cleanNumber(String(candidate || '').split('@')[0].split(':')[0]) === expected);
}

module.exports = {
  OWNERS,
  OWNER_CONFLICT,
  cleanNumber,
  resolveOwnerCandidates,
  createOwnerEvaluator,
  isOwner,
  isOwnerMessage,
  isOwnerNumberMessage,
  addOwner,
};
