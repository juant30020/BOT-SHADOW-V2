'use strict';

const { isOwnerMessage } = require('../config/owner');
const { integrationStore } = require('../config/integration');
const { identity } = require('../services/identity');

const DEFAULT_GROUP_MODULES = {
  primary: ['stickers', 'downloads', 'ai', 'utilities'],
  admin: ['stickers', 'reports', 'notifications', 'security', 'admin', 'ai'],
  purga: ['stickers', 'purga'],
  normal: ['stickers', 'utilities'],
};
const PRIVATE_MODULES = ['personal', 'utilities', 'ai', 'owner-tools'];

function cleanNumber(value) {
  return String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

/**
 * Administradores del bot, configurados por teléfono. Un LID solo cuenta si se conoce el
 * teléfono que hay detrás: comparar sus cifras con un número daría falsos resultados.
 */
function isBotAdmin(senderId, key = null) {
  const configured = new Set([
    ...integrationStore.get().botAdmins,
    ...String(process.env.BOT_ADMIN_NUMBERS || '').split(','),
  ].map(cleanNumber).filter(Boolean));
  if (!configured.size) return false;
  return [senderId, key?.participantAlt, key?.remoteJidAlt, key?.senderPn].filter(Boolean).some(id => {
    const isLid = String(id).endsWith('@lid');
    const phone = isLid ? identity.phoneOf(id) : cleanNumber(id);
    return Boolean(phone) && configured.has(phone);
  });
}

/** Encuentra a la persona en el grupo aunque WhatsApp use su teléfono en un sitio y su LID en otro. */
function findParticipant(metadata, ids) {
  const wanted = new Set([].concat(ids || []).filter(Boolean).flatMap(id => identity.idsOf(id)));
  return metadata?.participants?.find(item =>
    [item.id, item.jid, item.lid, item.phoneNumber, item.phone_number].some(id => id && wanted.has(String(id).replace(/:\d+@/, '@'))),
  ) || null;
}

const hasAdminRank = participant => participant?.admin === 'admin' || participant?.admin === 'superadmin'
  || participant?.isAdmin === true || participant?.isSuperAdmin === true;

function getGroupRole(chatId, config = integrationStore.get()) {
  for (const [role, jid] of Object.entries(config.groups)) {
    if (jid && jid === chatId) return role;
  }
  return 'normal';
}

function getPolicyModules(chatId, isGroup, config = integrationStore.get()) {
  if (!isGroup) return PRIVATE_MODULES;
  const role = getGroupRole(chatId, config);
  return config.policies[chatId]?.modules || DEFAULT_GROUP_MODULES[role] || DEFAULT_GROUP_MODULES.normal;
}

function canUseModule({ module, chatId, isGroup, senderId, key, owner = false }, config = integrationStore.get()) {
  const actualOwner = owner || isOwnerMessage(key, senderId);
  if (config.modules[module] === false && !actualOwner) return false;
  if (actualOwner || isBotAdmin(senderId, key)) return true;
  return getPolicyModules(chatId, isGroup, config).includes(module);
}

async function isGroupAdmin(sock, chatId, senderId) {
  if (!sock || !chatId?.endsWith('@g.us') || !senderId) return false;
  if (typeof sock.groupMetadata !== 'function') return false;
  const metadata = await sock.groupMetadata(chatId);
  return hasAdminRank(findParticipant(metadata, senderId));
}

async function botIsGroupAdmin(sock, chatId) {
  if (!sock?.user || !chatId?.endsWith('@g.us') || typeof sock.groupMetadata !== 'function') return false;
  const metadata = await sock.groupMetadata(chatId);
  const botCandidates = [
    sock.user.id,
    sock.user.jid,
    sock.user.lid,
    sock.user.phoneNumber,
    sock.user.altId,
  ].filter(Boolean);
  const botNumbers = new Set(botCandidates.map(cleanNumber).filter(Boolean));
  const participant = metadata.participants?.find(item => {
    const participantIds = [item.id, item.jid, item.lid, item.phoneNumber, item.phone_number].filter(Boolean);
    return participantIds.some(id => botCandidates.includes(id) || botNumbers.has(cleanNumber(id)));
  });
  return hasAdminRank(participant);
}

module.exports = {
  DEFAULT_GROUP_MODULES,
  PRIVATE_MODULES,
  canUseModule,
  getGroupRole,
  getPolicyModules,
  isBotAdmin,
  findParticipant,
  hasAdminRank,
  isGroupAdmin,
  botIsGroupAdmin,
};
