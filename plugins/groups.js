'use strict';

const { integrationStore } = require('../config/integration');
const { canUseModule, isGroupAdmin, botIsGroupAdmin } = require('../core/accessControl');
const { isOwnerMessage, OWNERS } = require('../config/owner');
const { commandName, commandRegistry } = require('../core/commandRegistry');
const { notifications } = require('../notifications/service');
const { getMessageContent, unwrapMessage, sendReaction } = require('../utils/common');
const { dialogService, dialog, featureLabel } = require('../core/dialogService');
const { identity } = require('../services/identity');
const { groupDataStore } = require('../services/groupDataStore');
const { groupLabel } = require('../utils/groupCache');
const logger = require('../utils/logger');
const {
  DEFAULT_WARNING_MESSAGE,
  formatWarning,
  parseWarningDetails,
  participantDisplayName,
  durationText,
} = require('../utils/moderation');

const TOOLS = new Set(['hidetag', 'kick', 'add', 'promote', 'demote', 'antidelete']);
const ALL_GROUP_FEATURES = ['welcome', 'goodbye', 'antilink', ...TOOLS];
const RECENT_EVENTS = new Map();
const LINK_PATTERN = /\b(?:https?:\/\/|www\.)[^\s]+/i;
const MAX_CACHED_MESSAGES = 500;
const MAX_HIDETAG = 1024;
// Motivos que devuelve WhatsApp por persona; la operación puede "terminar bien" sin haberse aplicado.
const PARTICIPANT_STATUS = {
  401: 'esa persona bloqueó al bot',
  403: 'su privacidad no permite añadirla; envíale el enlace de invitación',
  404: 'esa persona ya no está en el grupo o no usa WhatsApp',
  408: 'salió del grupo hace poco; envíale el enlace de invitación',
  409: 'ya está en el grupo',
};

// Qué se dice de cada acción sobre personas del grupo.
const PEOPLE_ACTIONS = {
  kick: { done: 'Fuera del grupo', failed: 'No se pudo expulsar', verb: 'expulsar' },
  add: { done: 'Añadido al grupo', failed: 'No se pudo añadir', verb: 'añadir' },
  promote: { done: 'Ahora administra el grupo', failed: 'No se pudo nombrar administrador', verb: 'nombrar administrador' },
  demote: { done: 'Ya no administra el grupo', failed: 'No se pudo quitar la administración', verb: 'quitar la administración' },
};
const DURATION_HELP = 'Tiempos: `30m` (minutos), `2h` (horas), `1d` (días), `1w` (semanas) o `permanente`.';
const stateWord = (command, on) => `${on ? 'activad' : 'desactivad'}${command === 'antilink' ? 'o' : 'a'}`;
const NEED_BOT_ADMIN = 'Nombra administrador a SHADOW en los ajustes del grupo y vuelve a intentarlo.';

/** Motivo de un rechazo. El 403 solo habla de privacidad al añadir; en el resto es que WhatsApp no lo permitió. */
function rejectionText(status, command) {
  if (status === 403 && command !== 'add') return 'WhatsApp no lo permitió';
  return PARTICIPANT_STATUS[status] || `WhatsApp respondió ${status}`;
}

/** Resultado real de una operación: WhatsApp puede responder sin error y aun así rechazarla. */
function participantStatus(result) {
  return Number(Array.isArray(result) ? result[0]?.status : 200) || 200;
}

function personName(jid) {
  const name = participantDisplayName(null, jid);
  return name === 'número no disponible' ? `@${String(jid).split('@')[0]}` : name;
}
const MESSAGE_TTL_MS = 60 * 60 * 1000;

function normalizeParticipantId(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  return value.id || value.jid || value.participant || value.phoneNumber || value.lid || null;
}

function cleanJidNumber(value) {
  return String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function isBotParticipant(sock, target) {
  const exact = new Set([
    sock?.user?.id,
    sock?.user?.jid,
    sock?.user?.lid,
    sock?.user?.phoneNumber,
    sock?.user?.altId,
  ].filter(Boolean).map(String));
  if ([...exact].some(own => identity.same(own, target))) return true;
  if (String(target).endsWith('@lid')) return exact.has(String(target));
  const number = cleanJidNumber(target);
  return exact.has(String(target)) || (number && [...exact].some(candidate => cleanJidNumber(candidate) === number));
}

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

function normalizeJid(value) {
  return String(value || '').replace(/:\d+@/g, '@');
}

function participantIds(participant) {
  return [...new Set([
    participant?.id,
    participant?.jid,
    participant?.lid,
    participant?.phoneNumber,
    participant?.phone_number,
  ].filter(Boolean).map(normalizeJid))];
}

function sameParticipantId(left, right) {
  const a = normalizeJid(left);
  const b = normalizeJid(right);
  if (a === b) return true;
  const leftNumber = cleanJidNumber(a);
  const rightNumber = cleanJidNumber(b);
  return !!leftNumber && leftNumber === rightNumber
    && a.endsWith('@s.whatsapp.net') && b.endsWith('@s.whatsapp.net');
}

function findParticipant(metadata, candidates) {
  const wanted = [...new Set(candidates.flatMap(candidate => [candidate, ...identity.idsOf(candidate)]))];
  return (metadata?.participants || []).find(participant =>
    participantIds(participant).some(id => wanted.some(candidate => sameParticipantId(id, candidate))),
  ) || null;
}

function isAdminParticipant(participant) {
  return participant?.admin === 'admin'
    || participant?.admin === 'superadmin'
    || participant?.isAdmin === true
    || participant?.isSuperAdmin === true;
}

function parseSilenceDuration(value) {
  const input = String(value || '').trim().toLowerCase();
  if (['perm', 'permanente', 'indefinido'].includes(input)) return null;
  const match = input.match(/^(\d{1,5})(s|m|h|d|w)$/);
  if (!match) throw new Error(`No entiendo ese tiempo. ${DURATION_HELP}`);
  const multipliers = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  const duration = Number(match[1]) * multipliers[match[2]];
  if (duration < 1000 || duration > 30 * 86_400_000) {
    throw new Error('El silencio puede durar hasta 30 días. Si quieres que no termine, escribe `permanente`.');
  }
  return duration;
}

function availableBanScopes(registry) {
  const scopes = new Set([...ALL_GROUP_FEATURES, ...TOOLS, 'all']);
  for (const plugin of registry?.plugins || []) {
    if (plugin.id) scopes.add(String(plugin.id).toLowerCase());
    if (plugin.module) scopes.add(String(plugin.module).toLowerCase());
    for (const token of [plugin.command, ...(plugin.aliases || [])]) {
      if (token) scopes.add(commandName(token));
    }
  }
  return scopes;
}

function parseBanScopes(values, registry) {
  const requested = values.flatMap(value => value.split(','))
    .map(value => value.trim().replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase())
    .filter(Boolean);
  if (!requested.length) throw new Error('Escribe qué quieres bloquear: uno o varios comandos separados por comas (`play, ytmp3`) o `all` para todos.');
  const normalized = [...new Set(requested)];
  if (normalized.includes('all')) return ['all'];
  const allowed = availableBanScopes(registry);
  const invalid = normalized.filter(scope => !allowed.has(scope));
  if (invalid.length) throw new Error(`No existe ningún comando llamado ${invalid.join(', ')}. Revisa los nombres con \`#menu\`.`);
  return normalized;
}

function moderationMention(message) {
  const mentions = messageContext(message).mentionedJid || [];
  return [...new Set(mentions.map(normalizeJid).filter(Boolean))];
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
  ownerCheck = isOwnerMessage,
  notify = notifications.notify,
  dataStore = groupDataStore,
  registry = commandRegistry,
  now = Date.now,
} = {}) {
  const cachedMessages = new Map();

  async function resolveModerationTarget(message, sock, chatId, { allowAdmin = false } = {}) {
    const mentions = moderationMention(message);
    if (mentions.length !== 1) throw new Error('Menciona a una sola persona con @, eligiéndola de la lista que muestra WhatsApp.');
    const metadata = await sock.groupMetadata(chatId);
    const participant = findParticipant(metadata, mentions);
    if (!participant) throw new Error('Esa persona no está ahora en el grupo.');
    const ids = [...new Set([...participantIds(participant), ...mentions])];
    if (ids.some(id => ownerCheck({ participantAlt: id, remoteJidAlt: id, senderPn: id }, id))) {
      throw new Error('El propietario del bot está protegido y no puede recibir sanciones.');
    }
    if (ids.some(id => isBotParticipant(sock, id))) throw new Error('No puedo aplicarme sanciones a mí mismo.');
    const targetAdmin = isAdminParticipant(participant);
    if (targetAdmin && !allowAdmin) throw new Error('Esa persona administra el grupo y solo el propietario del bot puede sancionarla.');
    return {
      participant,
      ids,
      jid: normalizeParticipantId(participant),
      admin: targetAdmin,
      name: participantDisplayName(participant, normalizeParticipantId(participant)),
    };
  }

  async function getModerationTarget(message, sock, chatId, reply, options = {}) {
    try { return await resolveModerationTarget(message, sock, chatId, options); } catch (error) {
      await reply(dialog.warn('No se aplicó nada', error.message));
      return null;
    }
  }

  function resolveTargetFromMetadata(metadata, targetJid) {
    return findParticipant(metadata, [targetJid]);
  }

  async function sendOwnerReport(sock, groupName, target, reason, report, botCanDelete = true) {
    const ownerNumber = String(store.get().identity?.ownerNumber || OWNERS[0] || '').replace(/\D/g, '');
    const ownerJid = ownerNumber ? `${ownerNumber}@s.whatsapp.net` : null;
    const adminGroup = store.get().groups.admin;
    if (!ownerJid && !adminGroup) throw new Error('No hay ningún propietario ni grupo administrativo configurado para recibir denuncias.');
    const warning = report.silenced
      ? `⚠️ Ya la denunciaron tres personas distintas: se aplicó un silencio automático.${botCanDelete ? '' : ' Para que funcione, nombra administrador a SHADOW en ese grupo.'}`
      : '';
    const lines = [
      '🚨 *NUEVA DENUNCIA*',
      '',
      `🏠 *Grupo:* ${groupName}`,
      `👤 *Persona denunciada:* ${target.name}`,
      `📝 *Motivo:* ${reason}`,
    ];
    if (warning) lines.push('', warning);
    lines.push('', adminGroup
      ? '📋 Responde a este aviso con `#ticket` para recibir el código de la denuncia.'
      : `🎫 *Ticket:* ${report.ticket}`);
    const choices = command => [
      '⚖️ *Qué puedes hacer:*',
      `› \`${command} silenciar\` — no podrá escribir`,
      `› \`${command} advertir\` — recibe una advertencia en el grupo`,
      `› \`${command} kick\` — sale del grupo`,
      `› \`${command} nada\` — cierra la denuncia sin medidas`,
    ].join('\n');
    if (!adminGroup) lines.push('', choices(`#denuncia resolver ${report.ticket}`));
    const text = commandRegistry.localize(lines.join('\n'));
    async function sendReportNotice(chat, textValue) {
      const sent = await sock.sendMessage(chat, { text: textValue });
      if (adminGroup && sent?.key?.id) {
        try {
          await dataStore.linkReportMessage(adminGroup, chat, sent.key.id, report.ticket);
        } catch (error) {
          logger.warn(`No se pudo asociar el aviso ${report.id} con su ticket: ${error.message}`);
          notify('errors', 'Una denuncia llegó, pero responder con #ticket a su aviso no funcionará. Su código está en #admin denuncias.', {
            key: `report-ticket-index:${report.id}:${chat}`,
          });
        }
      } else if (adminGroup) {
        logger.warn(`WhatsApp no devolvió el ID del aviso de denuncia ${report.id}; #ticket no podrá resolver esta respuesta.`);
        notify('errors', 'Una denuncia llegó, pero responder con #ticket a su aviso no funcionará. Su código está en #admin denuncias.', {
          key: `report-ticket-id:${report.id}:${chat}`,
        });
      }
    }
    let ownerDeliveryError = null;
    if (ownerJid) {
      try {
        await sendReportNotice(ownerJid, text);
      } catch (error) {
        ownerDeliveryError = error;
      }
    } else {
      ownerDeliveryError = new Error('No hay un número de propietario configurado para recibir denuncias.');
    }
    if (adminGroup) {
      try {
        await sendReportNotice(adminGroup, commandRegistry.localize(`${text}\n\n${choices('#admin resolver <código>')}`));
      } catch (error) {
        logger.warn(`No se pudo enviar la denuncia ${report.id} al grupo administrativo: ${error.message}`);
        notify('errors', `Una denuncia no pudo enviarse al grupo administrativo: ${error.message}`, {
          key: `report-admin-delivery:${report.id}`,
        });
      }
    }
    if (ownerDeliveryError) throw ownerDeliveryError;
  }

  async function handleReportDecision(message, sock, reply, body) {
    const words = body.trim().split(/\s+/);
    const ticket = words[2];
    const action = String(words[3] || '').toLowerCase();
    if (!ticket || !['silenciar', 'kick', 'advertir', 'nada'].includes(action)) {
      return reply(dialog.usage('Cómo resolver una denuncia', [
        ['#denuncia resolver <código> silenciar', 'no podrá escribir'],
        ['#denuncia resolver <código> advertir', 'recibe una advertencia en el grupo'],
        ['#denuncia resolver <código> kick', 'sale del grupo'],
        ['#denuncia resolver <código> nada', 'cierra la denuncia sin medidas'],
      ], 'El código llega con el aviso de cada denuncia.'));
    }
    const report = await dataStore.findReport(ticket);
    if (!report) return reply(dialog.warn('Denuncia no encontrada', 'Ese código no existe o está incompleto. Cópialo entero del aviso.'));
    if (!['open', 'auto-silenced'].includes(report.status)) return reply(dialog.info('Denuncia ya resuelta', 'Alguien cerró esta denuncia antes. No se aplicó nada nuevo.'));
    const metadata = await sock.groupMetadata(report.groupJid);
    const target = resolveTargetFromMetadata(metadata, report.target_jid);
    if (!target) return reply(dialog.info('Ya no está en el grupo', 'La persona denunciada salió del grupo, así que no se aplicó ninguna medida.'));
    const targetIds = [...new Set(participantIds(target))];
    if (targetIds.some(id => ownerCheck({ participantAlt: id, remoteJidAlt: id, senderPn: id }, id))
      || isAdminParticipant(target)) {
      return reply(dialog.denied('Persona protegida', 'No se pueden aplicar medidas al propietario del bot ni a administradores del grupo.'));
    }
    const actorJid = message.key.participant || message.key.remoteJid;
    if (action === 'silenciar') {
      await dataStore.addModerationRule(report.groupJid, {
        targetJid: report.target_jid,
        type: 'silence',
        reason: `Silencio decidido por el propietario sobre la denuncia ${report.id}`,
        actorJid,
        actorOwner: true,
        source: 'owner-report',
      });
    } else if (action === 'kick') {
      if (!await botAdminCheck(sock, report.groupJid)) {
        return reply(dialog.warn('SHADOW no administra ese grupo', `Para expulsar necesito ser administrador. ${NEED_BOT_ADMIN}`));
      }
      const status = participantStatus(await sock.groupParticipantsUpdate(report.groupJid, [report.target_jid], 'remove'));
      if (status !== 200) return reply(dialog.error('No se pudo expulsar', `Motivo: ${rejectionText(status, 'kick')}.\nLa denuncia sigue abierta.`));
      await dataStore.clearReportSilence(report.groupJid, targetIds);
    } else if (action === 'advertir') {
      await dataStore.addWarning(
        report.groupJid, report.target_jid, actorJid,
        `Denuncia: ${report.reason}`, DEFAULT_WARNING_MESSAGE,
      );
      await sock.sendMessage(report.groupJid, {
        text: formatWarning({
          targetJid: report.target_jid,
          reason: `Denuncia: ${report.reason}`,
          message: DEFAULT_WARNING_MESSAGE,
          actor: 'el propietario del bot',
        }),
        mentions: [report.target_jid],
      });
    }
    await dataStore.resolveReport(report.groupJid, report.id, action);
    return reply(action === 'nada'
      ? dialog.ok('Denuncia cerrada', 'No se aplicó ninguna medida. Si ya había un silencio automático, sigue activo.')
      : dialog.ok('Denuncia resuelta', `${participantDisplayName(target, report.target_jid)}: ${{ silenciar: 'ya no puede escribir en el grupo', kick: 'fuera del grupo', advertir: 'recibió una advertencia' }[action]}.`));
  }

  async function handler(message, sock, reply, isGroup, body, owner = false) {
    const chatId = message.key.remoteJid;
    const words = body.trim().split(/\s+/);
    const commandToken = words[0];
    const rawCommand = commandName(commandToken);
    const command = rawCommand === 'unban' ? 'deban' : rawCommand;
    const option = words[1]?.toLowerCase();
    if (command === 'denuncia' && option === 'resolver') {
      if (!owner) return reply(dialog.denied('Solo para el propietario', 'Las denuncias las resuelve el propietario del bot.'));
      return handleReportDecision(message, sock, reply, body);
    }
    if (!isGroup) return reply(dialog.info('Solo en grupos', 'Escribe este comando dentro del grupo donde quieras usarlo.'));
    const senderId = message.key.participant || '';
    const admin = owner || await groupAdminCheck(sock, chatId, senderId);

    if (['silence', 'dessilence', 'ban', 'deban', 'advertencia', 'denuncia'].includes(command)) {
      const prefix = store.get().prefixes[0];
      if (command === 'denuncia') {
        const reason = words.slice(2).join(' ').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
        if (!reason) {
          return reply(dialog.usage('Cómo denunciar', [[`${prefix}denuncia @persona motivo`]], `Ejemplo: \`${prefix}denuncia @persona insulta en el grupo\`\n\nLa denuncia llega a quien administra el bot. Con tres denuncias de personas distintas, se le silencia automáticamente.`));
        }
        const target = await getModerationTarget(message, sock, chatId, reply);
        if (!target) return;
        const actorIds = [senderId, message.key.participantAlt, message.key.remoteJidAlt, message.key.senderPn].filter(Boolean);
        if (actorIds.some(id => target.ids.some(targetId => sameParticipantId(id, targetId) || identity.same(id, targetId)))) {
          return reply(dialog.warn('No se envió la denuncia', 'No puedes denunciarte a ti mismo.'));
        }
        const report = await dataStore.createReport(chatId, target.jid, senderId, reason);
        if (report.duplicate) return reply(dialog.info('Ya la denunciaste', 'Tu denuncia anterior sobre esta persona sigue pendiente de revisión. No hace falta repetirla.'));
        const metadata = await sock.groupMetadata(chatId);
        const groupName = metadata?.subject ? String(metadata.subject).slice(0, 100) : await groupLabel(chatId, sock);
        let botCanDelete = true;
        if (report.silenced) {
          try { botCanDelete = await botAdminCheck(sock, chatId); } catch { botCanDelete = false; }
        }
        try {
          await sendOwnerReport(sock, groupName, target, reason, report, botCanDelete);
        } catch (error) {
          logger.warn(`Denuncia ${report.id} guardada, pero falló el aviso al owner: ${error.message}`);
          notify('security', `Hay una denuncia guardada que no pude enviar al propietario: ${error.message}`, {
            key: `report-owner-delivery:${chatId}:${report.id}`,
            chatId,
          });
          return reply(dialog.warn('Denuncia guardada, pero sin avisar', store.get().groups.admin
            ? 'No pude escribirle al propietario. Se intentó enviar también al grupo administrativo.'
            : 'No pude escribirle al propietario. Tendrá que verla en el panel o revisar su número en la configuración.'));
        }
        return reply(report.silenced
          ? dialog.ok('Denuncia enviada', `Ya son tres las personas que denunciaron a ${target.name}, así que se aplicó un silencio automático${botCanDelete ? '' : '. Para que funcione, SHADOW debe ser administrador del grupo'}.`)
          : dialog.ok('Denuncia enviada', `La revisará quien administra el bot. ${target.name} lleva ${report.count} de 3 denuncias para el silencio automático.`));
      }

      if (!admin) return reply(dialog.denied('Solo para administradores', 'Estas medidas las aplican los administradores del grupo o el propietario del bot.'));
      if (command === 'silence') {
        const reason = words.slice(3).join(' ').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
        if (!words[2]) {
          return reply(dialog.usage('Cómo silenciar a alguien', [[`${prefix}silence @persona tiempo motivo`]], `Ejemplo: \`${prefix}silence @persona 30m spam\`\n${DURATION_HELP}\n\nSus mensajes se borrarán durante ese tiempo.`));
        }
        let duration;
        try { duration = parseSilenceDuration(words[2]); } catch (error) { return reply(dialog.warn('Revisa el tiempo', error.message)); }
        if (!reason) return reply(dialog.warn('Falta el motivo', `Añádelo al final. Ejemplo: \`${prefix}silence @persona ${words[2]} spam\``));
        const target = await getModerationTarget(message, sock, chatId, reply, { allowAdmin: owner });
        if (!target) return;
        if (!await botAdminCheck(sock, chatId)) return reply(dialog.warn('SHADOW no administra este grupo', `Para borrar sus mensajes necesito ser administrador. ${NEED_BOT_ADMIN}`));
        const expiresAt = duration === null ? null : now() + duration;
        await dataStore.addModerationRule(chatId, {
          targetJid: target.jid, type: 'silence', reason, actorJid: senderId, actorOwner: owner, source: owner ? 'owner' : 'admin', expiresAt,
        });
        return reply(dialog.ok('Persona silenciada', [
          `› Persona: ${target.name}`,
          `› Tiempo: ${durationText(words[2])}`,
          `› Motivo: ${reason}`,
          '',
          `Sus mensajes se borrarán. Para quitarlo antes: \`${prefix}dessilence @persona\``,
        ]));
      }
      if (command === 'dessilence') {
        const target = await getModerationTarget(message, sock, chatId, reply, { allowAdmin: true });
        if (!target) return;
        const result = await dataStore.revokeModerationRules(chatId, target.ids, 'silence', { owner, revokedBy: senderId });
        if (result.remaining) return reply(dialog.denied('El silencio sigue activo', 'Lo aplicó el propietario del bot y solo esa persona puede retirarlo.'));
        return reply(result.revoked ? dialog.ok('Silencio retirado', `${target.name} ya puede volver a escribir.`) : dialog.info('No estaba en silencio', `${target.name} puede escribir con normalidad.`));
      }
      if (command === 'ban' || command === 'deban') {
        if (!words[1]) {
          return reply(command === 'ban'
            ? dialog.usage('Cómo bloquear comandos a alguien', [
              [`${prefix}ban @persona play, ytmp3`, 'no podrá usar esos comandos'],
              [`${prefix}ban @persona all`, 'no podrá usar ninguno'],
            ], 'Podrá seguir escribiendo en el grupo. Para impedírselo, usa `#silence`.')
            : dialog.usage('Cómo devolver los comandos', [
              [`${prefix}deban @persona play`, 'le devuelve ese comando'],
              [`${prefix}deban @persona all`, 'le devuelve todos'],
            ]));
        }
        const target = await getModerationTarget(message, sock, chatId, reply, { allowAdmin: command === 'deban' || owner });
        if (!target) return;
        let scopes;
        try { scopes = parseBanScopes(words.slice(2), registry); } catch (error) { return reply(dialog.warn('Revisa los comandos', error.message)); }
        const scopeText = scopes.includes('all') ? 'todos los comandos' : scopes.map(scope => `\`${scope}\``).join(', ');
        if (command === 'ban') {
          for (const scope of scopes) {
            await dataStore.addModerationRule(chatId, {
              targetJid: target.jid, type: 'ban', scope, reason: 'Restricción de uso aplicada por administración',
              actorJid: senderId, actorOwner: owner, source: owner ? 'owner' : 'admin',
            });
          }
          return reply(dialog.ok('Comandos bloqueados', [`› Persona: ${target.name}`, `› No podrá usar: ${scopeText}`, '', `Para devolvérselos: \`${prefix}deban @persona all\``]));
        }
        const result = await dataStore.revokeModerationRules(chatId, target.ids, 'ban', {
          owner, revokedBy: senderId, scopes: scopes.includes('all') ? null : scopes,
        });
        if (result.remaining) return reply(dialog.denied('Aún quedan bloqueos', 'Los aplicó el propietario del bot y solo esa persona puede retirarlos.'));
        return reply(result.revoked ? dialog.ok('Bloqueo retirado', `${target.name} ya puede volver a usar ${scopeText}.`) : dialog.info('No había bloqueos', `${target.name} no tenía bloqueado eso.`));
      }
      if (command === 'advertencia') {
        let details;
        try { details = parseWarningDetails(words.slice(2).join(' ')); } catch (error) {
          return reply(dialog.usage('Cómo advertir a alguien', [
            [`${prefix}advertencia @persona motivo`, 'usa el mensaje habitual'],
            [`${prefix}advertencia @persona motivo | mensaje`, 'con tu propio mensaje'],
          ], error.message));
        }
        const target = await getModerationTarget(message, sock, chatId, reply, { allowAdmin: owner });
        if (!target) return;
        await dataStore.addWarning(chatId, target.jid, senderId, details.reason, details.message);
        await sock.sendMessage(chatId, {
          text: formatWarning({
            targetJid: target.jid,
            reason: details.reason,
            message: details.message,
            actor: owner ? 'el propietario del bot' : 'la administración del grupo',
          }),
          mentions: [target.jid],
        });
        return reply(dialog.ok('Advertencia enviada', `Queda anotada en el historial de ${target.name}.`));
      }
    }

    if (command === 'antilink' || command === 'welcome' || command === 'goodbye') {
      if (!admin) return reply(dialog.denied('Solo para administradores', 'Esta opción la cambian los administradores del grupo o el propietario del bot.'));
      if (option === 'mensaje' || option === 'texto') {
        const text = body.trim().slice(commandToken.length).trim().replace(/^(?:mensaje|texto)\s+/i, '').trim();
        const prefix = store.get().prefixes[0];
        if (command === 'antilink') return reply(dialog.info('Sin mensaje propio', 'Los enlaces se borran en silencio, así que no hay texto que cambiar.'));
        if (!text) return reply(dialog.usage(`Mensaje de ${featureLabel(command).toLowerCase()}`, [[`${prefix}${command} texto tu mensaje`]], 'Escribe `{participant}` donde quieras mencionar a la persona y `{group}` donde vaya el nombre del grupo.'));
        store.update(config => {
          config.groupFeatures[chatId] = {
            ...config.groupFeatures[chatId],
            [`${command}Message`]: text.slice(0, 1500),
          };
        });
        return reply(dialog.ok(`Mensaje de ${featureLabel(command).toLowerCase()} guardado`, [`_${text.slice(0, 1500)}_`, ...(groupFeature(store, chatId, command) ? [] : ['', `Aún está desactivado. Actívalo con \`${prefix}${command} on\``])]));
      }
      if (option === 'reset') {
        store.update(config => {
          const features = { ...config.groupFeatures[chatId] };
          delete features[`${command}Message`];
          config.groupFeatures[chatId] = features;
        });
        return reply(dialog.ok('Mensaje restablecido', `${featureLabel(command)} vuelve a usar el texto original.`));
      }
      const prefix = store.get().prefixes[0];
      if (!['on', 'off'].includes(option)) {
        return reply(dialog.title('⚙️', `${featureLabel(command)}: ${stateWord(command, groupFeature(store, chatId, command))}`, [
          `› \`${prefix}${command} on\` — activar`,
          `› \`${prefix}${command} off\` — desactivar`,
          ...(command === 'antilink' ? [] : [`› \`${prefix}${command} texto tu mensaje\` — cambiar el mensaje`, `› \`${prefix}${command} reset\` — volver al mensaje original`]),
        ]));
      }
      store.update(config => {
        config.groupFeatures[chatId] = { ...config.groupFeatures[chatId], [command]: option === 'on' };
      });
      const effect = {
        welcome: ['Saludaré a cada persona que entre.', 'Ya no saludaré a quien entre.'],
        goodbye: ['Me despediré de quien salga.', 'Ya no me despediré de quien salga.'],
        antilink: ['Borraré los enlaces que envíen quienes no son administradores.', 'Ya no borraré los enlaces.'],
      }[command][option === 'on' ? 0 : 1];
      const needsAdmin = command === 'antilink' && option === 'on' && !await botAdminCheck(sock, chatId).catch(() => false);
      return reply(dialog.ok(`${featureLabel(command)}: ${stateWord(command, option === 'on')}`, [effect, needsAdmin && `\n⚠️ Todavía no puedo borrar mensajes. ${NEED_BOT_ADMIN}`]));
    }

    if (command === 'herramienta' || command === 'herramientas') {
      const feature = option;
      const enabled = words[2]?.toLowerCase();
      if (!admin) return reply(dialog.denied('Solo para administradores', 'Las herramientas las configuran los administradores del grupo o el propietario del bot.'));
      if ((!ALL_GROUP_FEATURES.includes(feature) && feature !== 'all') || !['on', 'off'].includes(enabled)) {
        return reply(dialog.title(option ? '✏️' : '⚙️', 'Herramientas de este grupo', [
          ...ALL_GROUP_FEATURES.map(name => `${groupFeature(store, chatId, name) ? '✅' : '❌'} \`${name}\` — ${featureLabel(name)}`),
          '',
          '› `#herramienta kick on` — activa una',
          '› `#herramienta kick off` — desactiva una',
          '› `#herramientas all on` — activa todas',
        ]));
      }
      store.update(config => {
        const features = { ...config.groupFeatures[chatId] };
        const names = feature === 'all' ? ALL_GROUP_FEATURES : [feature];
        for (const name of names) features[name] = enabled === 'on';
        config.groupFeatures[chatId] = features;
      });
      const state = enabled === 'on' ? 'activad' : 'desactivad';
      return reply(feature === 'all'
        ? dialog.ok(`Herramientas ${state}as`, `El cambio vale para las ${ALL_GROUP_FEATURES.length} herramientas de este grupo.`)
        : dialog.ok(`Herramienta ${state}a`, `› ${featureLabel(feature)} (\`${feature}\`)`));
    }

    if (!admin) return reply(dialog.denied('Solo para administradores', 'Este comando lo usan los administradores del grupo o el propietario del bot.'));
    if (!groupFeature(store, chatId, command)) return reply(dialog.warn('Herramienta desactivada', `*${featureLabel(command)}* no está activa en este grupo. Actívala con \`#herramienta ${command} on\` y repite el comando.`));

    if (command === 'hidetag') {
      const metadata = await sock.groupMetadata(chatId);
      const members = (metadata.participants || []).map(normalizeParticipantId).filter(Boolean).map(String);
      if (!members.length || members.length > MAX_HIDETAG) return reply(dialog.error('No se pudo avisar a todos', `El grupo supera las ${MAX_HIDETAG} personas o no pude leer la lista.`));
      const text = body.trim().slice(commandToken.length).trim() || ' ';
      await sock.sendMessage(chatId, { text, mentions: members }, { quoted: message });
      return;
    }

    if (['kick', 'add', 'promote', 'demote'].includes(command)) {
      if (!await botAdminCheck(sock, chatId)) {
        await sendReaction(sock, message, '❌');
        return reply(dialog.warn('SHADOW no administra este grupo', `Para ${PEOPLE_ACTIONS[command].verb} necesito ser administrador. ${NEED_BOT_ADMIN}`));
      }
      let targets = mentionedJids(message);
      if (command === 'add' && !targets.length) {
        const number = (words[1] || '').replace(/\D/g, '');
        if (number.length < 8 || number.length > 15) return reply(dialog.usage('Cómo añadir a alguien', [['#add 573001234567']], 'Escribe el número con el código del país, sin espacios ni el signo +.'));
        targets = [`${number}@s.whatsapp.net`];
      }
      if (!targets.length) return reply(dialog.usage(`Cómo ${PEOPLE_ACTIONS[command].verb}`, [[`#${command} @persona`]], 'Menciona a una o varias personas, o responde a un mensaje suyo.'));
      const operation = { kick: 'remove', add: 'add', promote: 'promote', demote: 'demote' }[command];
      const bulk = targets.length > 1;
      const safeTargets = targets.filter(target => {
        if (isBotParticipant(sock, target)) return false;
        const targetIsOwner = ownerCheck({ participantAlt: target, remoteJidAlt: target }, target);
        const ownerPromote = command === 'promote' && owner && targetIsOwner && !bulk;
        return !targetIsOwner || ownerPromote;
      });
      if (!safeTargets.length) {
        await sendReaction(sock, message, '❌');
        return reply(dialog.denied('Persona protegida', 'No aplico esta acción al propietario del bot ni a mí mismo.'));
      }
      const done = [];
      const failed = [];
      for (const target of safeTargets) {
        try {
          const status = participantStatus(await sock.groupParticipantsUpdate(chatId, [target], operation));
          if (status === 200) done.push(personName(target));
          else failed.push(`${personName(target)}: ${rejectionText(status, command)}`);
        } catch (error) {
          logger.warn(`[groups] Falló ${command}: ${error.message}`);
          failed.push(`${personName(target)}: WhatsApp no completó la acción`);
        }
      }
      const { done: doneTitle, failed: failedTitle } = PEOPLE_ACTIONS[command];
      if (failed.length) await sendReaction(sock, message, '❌');
      // Un solo mensaje con el resultado de todas las personas.
      if (!done.length) await reply(dialog.error(failedTitle, failed.map(line => `› ${line}`)));
      else await reply(dialog.ok(doneTitle, [...done.map(name => `› ${name}`), ...(failed.length ? ['', `❌ ${failedTitle}:`, ...failed.map(line => `› ${line}`)] : [])]));
      return;
    }

    return reply(dialog.warn('Comando no reconocido', 'Consulta los disponibles con `#menu`.'));
  }

  async function observeMessage(message, sock) {
    const chatId = message?.key?.remoteJid;
    if (!chatId?.endsWith('@g.us') || !message?.message) return false;
    if (message.key.fromMe) return false;
    const senderIds = [...new Set([
      message.key.participant,
      message.key.participantAlt,
      message.key.remoteJidAlt,
      message.key.senderPn,
    ].filter(Boolean).map(normalizeJid))];
    if (!senderIds.length || senderIds.some(id =>
      ownerCheck({ participantAlt: id, remoteJidAlt: id, senderPn: id }, id),
    )) return false;
    const silenceRules = await dataStore.activeModerationRules(chatId, senderIds, 'silence', now());
    if (silenceRules.length) {
      try {
        if (!await botAdminCheck(sock, chatId)) throw new Error('SHADOW ya no es administrador del grupo.');
        await sock.sendMessage(chatId, { delete: message.key });
      } catch (error) {
        notify('security', `No pude borrar el mensaje de una persona silenciada: ${error.message}`, {
          key: `silence-delete:${chatId}`,
          chatId,
        });
      }
      return true;
    }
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
      notify('security', `No puedo borrar enlaces en *${await groupLabel(chatId, sock)}*: SHADOW no es administrador de ese grupo.`, { key: `antilink-no-admin:${chatId}` });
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
      text: `*🗑️ Mensaje borrado*${item.sender ? `\n@${item.sender.split('@')[0]} había escrito:` : ''}\n\n${item.text}`,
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
    if (!chatId?.endsWith('@g.us')) return;
    if (update.action === 'remove') {
      const removedIds = [...new Set((update.participants || []).map(normalizeParticipantId).filter(Boolean).map(normalizeJid))];
      await dataStore.clearReportSilence(chatId, removedIds);
    }
    const action = update.action === 'add' ? 'welcome' : update.action === 'remove' ? 'goodbye' : null;
    if (!action || !groupFeature(store, chatId, action)) return;
    const participants = [...new Set((update.participants || []).map(normalizeParticipantId).filter(Boolean).map(String))].slice(0, 20);
    if (!participants.length) return;
    const key = `${chatId}:${action}:${participants.sort().join(',')}`;
    if (RECENT_EVENTS.has(key) && now() - RECENT_EVENTS.get(key) < 5000) return;
    RECENT_EVENTS.set(key, now());
    for (const [eventKey, at] of RECENT_EVENTS) if (now() - at > 10_000) RECENT_EVENTS.delete(eventKey);
    const botId = normalizeParticipantId(sock?.user?.id) || String(sock?.user?.id || '');
    const realParticipants = participants.filter(id => id !== botId);
    if (!realParticipants.length) return;
    let subject = 'este grupo';
    try {
      const metadata = typeof sock?.groupMetadata === 'function' ? await sock.groupMetadata(chatId) : null;
      subject = metadata?.subject || subject;
      if (metadata) await groupDataStore.syncGroup(chatId, metadata);
    } catch {}
    const mentionText = realParticipants.map(id => `@${id.split('@')[0]}`).join(', ');
    const custom = groupMessage(store, chatId, action);
    const formattedCustom = custom
      ? custom.replace(/\{participant\}/gi, mentionText).replace(/\{group\}/gi, subject)
      : null;
    const detail = custom
      ? (formattedCustom.includes(mentionText) ? formattedCustom : `${mentionText}\n${formattedCustom}`)
      : action === 'welcome'
        ? `*🌑 ¡Te damos la bienvenida a ${subject}!*\n\nHola, ${mentionText}. Preséntate cuando quieras y lee las reglas del grupo.`
        : `*👋 Hasta pronto*\n\n${mentionText} ya no está en ${subject}.`;
    if (action === 'welcome') await new Promise(resolve => setTimeout(resolve, 3000));
    await sock.sendMessage(chatId, {
      text: dialogService.render('notification', detail),
      mentions: realParticipants,
    });
  }

  return {
    id: 'group-tools',
    command: '#antilink',
    aliases: [
      '#welcome', '#goodbye', '#herramienta', '#herramientas', '#hidetag', '#kick', '#add', '#promote', '#demote',
      '#silence', '#dessilence', '#ban', '#deban', '#unban', '#advertencia', '#denuncia',
    ],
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
