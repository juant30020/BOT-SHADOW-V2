'use strict';

const { integrationStore } = require('../config/integration');
const { canUseModule, isGroupAdmin, botIsGroupAdmin } = require('../core/accessControl');
const { commandName } = require('../core/commandRegistry');
const { notifications } = require('../notifications/service');
const { getMessageContent, unwrapMessage } = require('../utils/common');
const { dialogService } = require('../core/dialogService');

const TOOLS = new Set(['hidetag', 'kick', 'add', 'promote', 'demote', 'antidelete']);
const RECENT_EVENTS = new Map();
const LINK_PATTERN = /\b(?:https?:\/\/|www\.)[^\s]+/i;
const MAX_CACHED_MESSAGES = 500;
const MESSAGE_TTL_MS = 60 * 60 * 1000;

function messageContext(message) {
  const content = unwrapMessage(message?.message);
  return content?.extendedTextMessage?.contextInfo
    || content?.imageMessage?.contextInfo
    || content?.videoMessage?.contextInfo
    || content?.documentMessage?.contextInfo
    || {};
}

function mentionedJids(message) {
  const context = messageContext(message);
  const mentions = Array.isArray(context.mentionedJid) ? context.mentionedJid : [];
  const quoted = context.participant;
  return [...new Set([...mentions, ...(quoted ? [quoted] : [])])];
}

function groupFeature(store, chatId, feature) {
  return store.get().groupFeatures?.[chatId]?.[feature] === true;
}

function groupMessage(store, chatId, feature) {
  const value = store.get().groupFeatures?.[chatId]?.[`${feature}Message`];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function createGroupPlugin({
  store = integrationStore,
  groupAdminCheck = isGroupAdmin,
  botAdminCheck = botIsGroupAdmin,
  notify = notifications.notify,
  now = Date.now,
} = {}) {
  const cachedMessages = new Map();

  async function handler(message, sock, reply, isGroup, body, owner = false) {
    if (!isGroup) return reply('Esta herramienta solo funciona dentro de un grupo.');
    const chatId = message.key.remoteJid;
    const senderId = message.key.participant || '';
    const commandToken = body.trim().split(/\s+/, 1)[0];
    const command = commandName(commandToken);
    const words = body.trim().split(/\s+/);
    const option = words[1]?.toLowerCase();
    const admin = owner || await groupAdminCheck(sock, chatId, senderId);

    if (command === 'antilink' || command === 'welcome' || command === 'goodbye') {
      if (!admin) return reply('Solo el propietario o un administrador de este grupo puede cambiar esta opción.');
      if (option === 'mensaje' || option === 'texto') {
        const text = body.trim().slice(commandToken.length).trim().replace(/^(?:mensaje|texto)\s+/i, '').trim();
        const prefix = integrationStore.get().prefixes[0];
        if (!text) return reply(`Uso: \`${prefix}${command} texto <mensaje personalizable>\`.`);
        store.update(config => {
          config.groupFeatures[chatId] = {
            ...config.groupFeatures[chatId],
            [`${command}Message`]: text.slice(0, 1500),
          };
        });
        return reply(`Mensaje de ${command} actualizado para este grupo.`);
      }
      if (option === 'reset') {
        store.update(config => {
          const features = { ...config.groupFeatures[chatId] };
          delete features[`${command}Message`];
          config.groupFeatures[chatId] = features;
        });
        return reply(`Mensaje de ${command} restablecido.`);
      }
      const prefix = integrationStore.get().prefixes[0];
      if (!['on', 'off'].includes(option)) return reply(`Uso: \`${prefix}${command} on|off|texto <mensaje>\`.`);
      store.update(config => {
        config.groupFeatures[chatId] = { ...config.groupFeatures[chatId], [command]: option === 'on' };
      });
      return reply(`${command} ${option} en este grupo.`);
    }

    if (command === 'herramienta') {
      const feature = option;
      const enabled = words[2]?.toLowerCase();
      if (!admin) return reply('Solo el propietario o un administrador de este grupo puede configurar herramientas.');
      if (!TOOLS.has(feature) || !['on', 'off'].includes(enabled)) {
        return reply('Uso: `#herramienta hidetag|kick|add|promote|demote|antidelete on|off`.');
      }
      store.update(config => {
        config.groupFeatures[chatId] = { ...config.groupFeatures[chatId], [feature]: enabled === 'on' };
      });
      return reply(`Herramienta ${feature} ${enabled} en este grupo.`);
    }

    if (!admin) return reply('Solo el propietario o un administrador de este grupo puede usar esta herramienta.');
    if (!groupFeature(store, chatId, command)) return reply(`La herramienta ${command} está desactivada. Un administrador puede habilitarla con \`#herramienta ${command} on\`.`);

    if (command === 'hidetag') {
      const metadata = await sock.groupMetadata(chatId);
      const members = (metadata.participants || []).map(item => item.id).filter(Boolean);
      if (!members.length || members.length > 256) return reply('No se pudo enviar el hidetag: el tamaño del grupo excede el límite seguro.');
      const text = body.trim().slice(commandToken.length).trim() || ' ';
      await sock.sendMessage(chatId, { text, mentions: members }, { quoted: message });
      return;
    }

    if (['kick', 'add', 'promote', 'demote'].includes(command)) {
      if (!await botAdminCheck(sock, chatId)) return reply('El bot necesita ser administrador del grupo para realizar esta acción.');
      let targets = mentionedJids(message);
      if (command === 'add' && !targets.length) {
        const number = (words[1] || '').replace(/\D/g, '');
        if (number.length < 8 || number.length > 15) return reply('Uso: `#add <número internacional>` o menciona al participante.');
        targets = [`${number}@s.whatsapp.net`];
      }
      if (targets.length !== 1) return reply(`Menciona a un solo participante para usar #${command}.`);
      const operation = { kick: 'remove', add: 'add', promote: 'promote', demote: 'demote' }[command];
      await sock.groupParticipantsUpdate(chatId, targets, operation);
      return reply(`Acción ${command} realizada para ${targets[0].split('@')[0]}.`);
    }

    return reply('Herramienta no reconocida.');
  }

  async function observeMessage(message, sock) {
    const chatId = message?.key?.remoteJid;
    if (!chatId?.endsWith('@g.us') || !message?.message) return false;
    if (!canUseModule({ module: 'groups', chatId, isGroup: true }, store.get())) return false;
    if (groupFeature(store, chatId, 'antidelete') && !message.key.fromMe) {
      const text = getMessageContent(message);
      if (text && message.key.id) {
        const key = `${chatId}:${message.key.id}`;
        cachedMessages.delete(key);
        cachedMessages.set(key, {
          sender: message.key.participant || '',
          text: text.slice(0, 2000),
          at: now(),
        });
        for (const [cachedId, item] of cachedMessages) {
          if (now() - item.at > MESSAGE_TTL_MS || cachedMessages.size > MAX_CACHED_MESSAGES) cachedMessages.delete(cachedId);
        }
      }
    }
    if (!groupFeature(store, chatId, 'antilink')) return false;
    const content = unwrapMessage(message.message);
    const text = [content?.conversation, content?.extendedTextMessage?.text, content?.imageMessage?.caption, content?.videoMessage?.caption]
      .filter(Boolean).join('\n');
    if (!LINK_PATTERN.test(text)) return false;
    const sender = message.key.participant || '';
    if (await groupAdminCheck(sock, chatId, sender)) return false;
    if (!await botAdminCheck(sock, chatId)) {
      notify('security', `Antilink activo sin permisos de administrador en ${chatId}.`, { key: `antilink-no-admin:${chatId}` });
      return false;
    }
    await sock.sendMessage(chatId, { delete: message.key });
    return true;
  }

  async function restoreDeleted(sock, key) {
    const chatId = key?.remoteJid;
    if (!chatId?.endsWith('@g.us') || !key.id || !groupFeature(store, chatId, 'antidelete')
      || !canUseModule({ module: 'groups', chatId, isGroup: true }, store.get())) return;
    const cacheKey = `${chatId}:${key.id}`;
    const item = cachedMessages.get(cacheKey);
    if (!item || now() - item.at > MESSAGE_TTL_MS) return;
    cachedMessages.delete(cacheKey);
    await sock.sendMessage(chatId, {
      text: `[MENSAJE ELIMINADO]${item.sender ? ` @${item.sender.split('@')[0]}` : ''}:\n${item.text}`,
      ...(item.sender ? { mentions: [item.sender] } : {}),
    });
  }

  async function handleMessageUpdate(sock, updates, revokeType) {
    for (const item of updates || []) {
      if (revokeType !== undefined && item?.update?.messageStubType === revokeType && item.key) {
        await restoreDeleted(sock, item.key);
      }
    }
  }

  async function handleMessageDelete(sock, event) {
    for (const key of event?.keys || []) await restoreDeleted(sock, key);
  }

  async function handleParticipantUpdate(sock, update) {
    const chatId = update?.id;
    if (!chatId?.endsWith('@g.us') || !canUseModule({ module: 'groups', chatId, isGroup: true }, store.get())) return;
    const action = update.action === 'add' ? 'welcome' : update.action === 'remove' ? 'goodbye' : null;
    if (!action || !groupFeature(store, chatId, action)) return;
    const participants = [...new Set((update.participants || []).filter(Boolean))].slice(0, 20);
    if (!participants.length) return;
    const key = `${chatId}:${action}:${participants.sort().join(',')}`;
    if (RECENT_EVENTS.has(key) && now() - RECENT_EVENTS.get(key) < 5000) return;
    RECENT_EVENTS.set(key, now());
    for (const [eventKey, at] of RECENT_EVENTS) if (now() - at > 10_000) RECENT_EVENTS.delete(eventKey);
    const botId = sock?.user?.id || '';
    const realParticipants = participants.filter(id => id !== botId);
    if (!realParticipants.length) return;
    let subject = 'este grupo';
    try {
      const metadata = typeof sock?.groupMetadata === 'function' ? await sock.groupMetadata(chatId) : null;
      subject = metadata?.subject || subject;
    } catch {}
    const mentionText = realParticipants.map(id => `@${id.split('@')[0]}`).join(', ');
    const custom = groupMessage(store, chatId, action);
    const detail = custom
      ? custom.replace(/\{participant\}/gi, mentionText).replace(/\{group\}/gi, subject)
      : action === 'welcome'
        ? `¡Bienvenido/a a ${subject}! 🌑\n\nParticipante: ${mentionText}\nPásala bien y respeta las reglas del grupo.`
        : `Adiós de ${subject}\n\nParticipante: ${mentionText}`;
    await sock.sendMessage(chatId, {
      text: dialogService.render('notification', detail),
      mentions: realParticipants,
    });
  }

  return {
    id: 'group-tools',
    command: '#antilink',
    aliases: ['#welcome', '#goodbye', '#herramienta', '#hidetag', '#kick', '#add', '#promote', '#demote'],
    module: 'groups',
    handler,
    observeMessage,
    handleParticipantUpdate,
    handleMessageUpdate,
    handleMessageDelete,
  };
}

module.exports = createGroupPlugin();
module.exports.createGroupPlugin = createGroupPlugin;
