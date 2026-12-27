'use strict';

const { integrationStore } = require('../config/integration');
const { isOwnerMessage } = require('../config/owner');
const { isGroupAdmin, botIsGroupAdmin } = require('../core/accessControl');
const { commandName, commandRegistry } = require('../core/commandRegistry');
const { groupDataStore } = require('../services/groupDataStore');
const { unwrapMessage } = require('../utils/common');
const { groupLabel } = require('../utils/groupCache');
const { dialog } = require('../core/dialogService');
const { identity } = require('../services/identity');
const {
  DEFAULT_WARNING_MESSAGE,
  durationText,
  formatWarning,
  participantDisplayName,
} = require('../utils/moderation');

const PARTICIPANT_LEFT = { 403: 'WhatsApp no lo permitió', 404: 'esa persona ya no está en el grupo' };

const HELP = [
  '*🧰 Grupo administrativo*',
  '',
  'Desde aquí se modera el grupo principal.',
  '',
  '*Denuncias*',
  '› `#admin denuncias` — ver las pendientes',
  '› `#admin resolver <código> silenciar` — no podrá escribir',
  '› `#admin resolver <código> advertir` — recibe una advertencia',
  '› `#admin resolver <código> kick` — sale del grupo',
  '› `#admin resolver <código> nada` — cierra sin medidas',
  '› `#ticket` — respondiendo a un aviso, te da su código',
  '',
  '*Personas*',
  '› `#admin silencio @persona 30m spam` — silenciar',
  '› `#admin dessilence @persona` — quitar el silencio',
  '› `#admin ban @persona play` — bloquear un comando (`all` para todos)',
  '› `#admin deban @persona all` — devolver los comandos',
  '',
  '*Estado*',
  '› `#admin estado` — resumen del grupo principal',
  '',
  '_Tiempos: 30m, 2h, 1d, 1w o permanente._',
].join('\n');

function normalizeJid(value) {
  return String(value || '').replace(/:\d+@/g, '@');
}

function numberOf(value) {
  return normalizeJid(value).split('@')[0].replace(/\D/g, '');
}

function sameJid(left, right) {
  const a = normalizeJid(left);
  const b = normalizeJid(right);
  if (a === b || identity.same(a, b)) return true;
  return a.endsWith('@s.whatsapp.net') && b.endsWith('@s.whatsapp.net')
    && numberOf(a) !== '' && numberOf(a) === numberOf(b);
}

function mentionedJids(message) {
  const content = unwrapMessage(message?.message);
  const context = content?.extendedTextMessage?.contextInfo
    || content?.imageMessage?.contextInfo
    || content?.videoMessage?.contextInfo
    || content?.documentMessage?.contextInfo
    || {};
  const mentions = context.mentionedJid;
  return [...new Set((Array.isArray(mentions) ? mentions : []).map(normalizeJid).filter(Boolean))];
}

function quotedMessageId(message) {
  const content = unwrapMessage(message?.message);
  return content?.extendedTextMessage?.contextInfo?.stanzaId
    || content?.imageMessage?.contextInfo?.stanzaId
    || content?.videoMessage?.contextInfo?.stanzaId
    || content?.documentMessage?.contextInfo?.stanzaId
    || null;
}

function participantIds(participant) {
  return [participant?.id, participant?.jid, participant?.lid, participant?.phoneNumber, participant?.phone_number]
    .filter(Boolean).map(normalizeJid);
}

function isAdmin(participant) {
  return participant?.admin === 'admin' || participant?.admin === 'superadmin'
    || participant?.isAdmin === true || participant?.isSuperAdmin === true;
}

function parseDuration(value) {
  const input = String(value || '').toLowerCase();
  if (['perm', 'permanente', 'indefinido'].includes(input)) return null;
  const match = input.match(/^(\d{1,5})(s|m|h|d|w)$/);
  if (!match) throw new Error('No entiendo ese tiempo. Usa `30m`, `2h`, `1d`, `1w` o `permanente`.');
  const scale = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  const duration = Number(match[1]) * scale[match[2]];
  if (duration < 1000 || duration > 30 * 86_400_000) {
    throw new Error('El silencio puede durar hasta 30 días. Si quieres que no termine, escribe `permanente`.');
  }
  return duration;
}

function parseScopes(values, registry) {
  const requested = values.flatMap(value => value.split(','))
    .map(value => commandName(value.trim()))
    .filter(Boolean);
  if (!requested.length) throw new Error('Escribe qué comandos, separados por comas (`play, ytmp3`), o `all` para todos.');
  const unique = [...new Set(requested)];
  if (unique.includes('all')) return ['all'];
  const allowed = new Set();
  for (const plugin of registry.plugins || []) {
    if (plugin.id) allowed.add(String(plugin.id).toLowerCase());
    if (plugin.module) allowed.add(String(plugin.module).toLowerCase());
    for (const token of [plugin.command, ...(plugin.aliases || [])]) {
      if (token) allowed.add(commandName(token));
    }
  }
  const invalid = unique.filter(scope => !allowed.has(scope));
  if (invalid.length) throw new Error(`No existe ningún comando llamado ${invalid.join(', ')}. Revisa los nombres con \`#menu\`.`);
  return unique;
}

const NO_PRIMARY = dialog.warn('Falta el grupo principal', 'El propietario debe escribir `#grupo vincular principal` dentro del grupo que se va a moderar.');
const NO_ADMIN = dialog.warn('Falta el grupo administrativo', 'Escribe `#grupo vincular admin` dentro del grupo que usarás para administrar.');
const personOf = target => participantDisplayName(target.target, target.jid);

function ownerActor(message, senderId) {
  return isOwnerMessage(message?.key, senderId);
}

function createAdminControlPlugin({
  store = integrationStore,
  dataStore = groupDataStore,
  registry = commandRegistry,
  groupAdminCheck = isGroupAdmin,
  botAdminCheck = botIsGroupAdmin,
  ownerCheck = ownerActor,
  now = Date.now,
} = {}) {
  async function resolveTarget(sock, groupJid, message, owner) {
    const mentions = mentionedJids(message);
    if (mentions.length !== 1) throw new Error('Menciona a una sola persona con @, eligiéndola de la lista que muestra WhatsApp.');
    const metadata = await sock.groupMetadata(groupJid);
    const target = (metadata.participants || []).find(participant =>
      participantIds(participant).some(id => mentions.some(mention => sameJid(id, mention))),
    );
    if (!target) throw new Error('Esa persona no está en el grupo principal.');
    const ids = [...new Set([...participantIds(target), ...mentions])];
    if (ids.some(id => ownerCheck({ participantAlt: id, remoteJidAlt: id, senderPn: id }, id))) {
      throw new Error('El propietario del bot está protegido y no puede recibir sanciones.');
    }
    if (isAdmin(target) && !owner) throw new Error('Esa persona administra el grupo principal y solo el propietario del bot puede sancionarla.');
    return { target, ids, jid: normalizeJid(target.id || target.jid || target.lid) };
  }

  async function listReports(sock, reply) {
    const primary = store.get().groups.primary;
    if (!primary) return reply(NO_PRIMARY);
    const reports = await dataStore.listReports(primary);
    if (!reports.length) return reply(dialog.ok('Sin denuncias pendientes', 'No hay nada por revisar en el grupo principal.'));
    const metadata = await sock.groupMetadata(primary);
    const rows = reports.map(report => {
      const participant = (metadata.participants || []).find(entry =>
        participantIds(entry).some(id => sameJid(id, report.target_jid)),
      );
      return `*${participantDisplayName(participant, report.target_jid)}*\n› Motivo: ${report.reason}\n› Código: \`${report.ticket}\``;
    });
    return reply(`*📋 Denuncias pendientes: ${reports.length}*\n\n${rows.join('\n\n')}\n\nPara cerrar una: \`#admin resolver <código> silenciar\`. En lugar de \`silenciar\` también vale \`advertir\`, \`kick\` o \`nada\`.`);
  }

  async function resolveReport(sock, reply, actorJid, owner, ticket, action) {
    if (!ticket || !['silenciar', 'kick', 'advertir', 'nada'].includes(action)) {
      return reply(dialog.usage('Cómo resolver una denuncia', [
        ['#admin resolver <código> silenciar', 'no podrá escribir'],
        ['#admin resolver <código> advertir', 'recibe una advertencia en el grupo'],
        ['#admin resolver <código> kick', 'sale del grupo'],
        ['#admin resolver <código> nada', 'cierra la denuncia sin medidas'],
      ], 'El código aparece en `#admin denuncias`.'));
    }
    const report = await dataStore.findReport(ticket);
    if (!report || report.groupJid !== store.get().groups.primary) {
      return reply(dialog.warn('Denuncia no encontrada', 'Ese código no existe o es de otro grupo. Cópialo entero de `#admin denuncias`.'));
    }
    if (!['open', 'auto-silenced'].includes(report.status)) {
      return reply(dialog.info('Denuncia ya resuelta', 'Alguien la cerró antes. No se aplicó nada nuevo.'));
    }
    const metadata = await sock.groupMetadata(report.groupJid);
    const target = (metadata.participants || []).find(participant =>
      participantIds(participant).some(id => sameJid(id, report.target_jid)),
    );
    if (!target) return reply(dialog.info('Ya no está en el grupo', 'La persona denunciada salió del grupo, así que no se aplicó ninguna medida.'));
    const targetIds = participantIds(target);
    if (targetIds.some(id => ownerCheck({ participantAlt: id, remoteJidAlt: id, senderPn: id }, id))
      || isAdmin(target)) {
      return reply(dialog.denied('Persona protegida', 'No se pueden aplicar medidas al propietario del bot ni a administradores del grupo principal.'));
    }
    if (action === 'silenciar') {
      await dataStore.addModerationRule(report.groupJid, {
        targetJid: report.target_jid,
        type: 'silence',
        reason: `Silencio decidido por administración sobre la denuncia ${report.id}`,
        actorJid,
        actorOwner: owner,
        source: owner ? 'owner-admin-group' : 'admin-group',
      });
    } else if (action === 'kick') {
      if (!await botAdminCheck(sock, report.groupJid)) {
        return reply(dialog.warn('SHADOW no administra el grupo principal', 'Para expulsar, nombra administrador a SHADOW en ese grupo.'));
      }
      const result = await sock.groupParticipantsUpdate(report.groupJid, [report.target_jid], 'remove');
      const status = Number(Array.isArray(result) ? result[0]?.status : 200) || 200;
      if (status !== 200) return reply(dialog.error('No se pudo expulsar', `Motivo: ${PARTICIPANT_LEFT[status] || `WhatsApp respondió ${status}`}.\nLa denuncia sigue abierta.`));
      await dataStore.clearReportSilence(report.groupJid, targetIds);
    } else if (action === 'advertir') {
      const reason = `Denuncia: ${report.reason}`;
      await dataStore.addWarning(report.groupJid, report.target_jid, actorJid, reason, DEFAULT_WARNING_MESSAGE);
      await sock.sendMessage(report.groupJid, {
        text: formatWarning({
          targetJid: report.target_jid,
          reason,
          message: DEFAULT_WARNING_MESSAGE,
          actor: owner ? 'el propietario del bot' : 'la administración del grupo',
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
    const chatId = message?.key?.remoteJid || '';
    const senderId = message?.key?.participant || chatId;
    owner = owner || ownerCheck(message, senderId);
    const config = store.get();
    const command = commandName(body.trim().split(/\s+/, 1)[0]);

    if (command === 'ticket') {
      if (!owner && (!isGroup || chatId !== config.groups.admin
        || !await groupAdminCheck(sock, chatId, senderId))) {
        return reply(dialog.denied('Solo para administradores', 'Los códigos de denuncia los piden los administradores del grupo administrativo.'));
      }
      if (!config.groups.admin) return reply(NO_ADMIN);
      const quotedId = quotedMessageId(message);
      if (!quotedId) return reply(dialog.usage('Cómo obtener el código', [['#ticket']], 'Mantén pulsado el aviso de la denuncia, elige *Responder* y escribe el comando.'));
      const ticket = await dataStore.reportTicketForMessage(config.groups.admin, chatId, quotedId);
      if (!ticket) return reply(dialog.warn('Ese mensaje no es una denuncia', 'Responde directamente al aviso de la denuncia, o busca el código con `#admin denuncias`.'));
      await sock.sendMessage(chatId, { text: ticket });
      return;
    }

    if (command === 'comandos-admin') {
      if (owner && chatId !== config.groups.admin) {
        if (!config.groups.admin) return reply(NO_ADMIN);
        await sock.sendMessage(config.groups.admin, { text: commandRegistry.localize(HELP) });
        return reply(dialog.ok('Ayuda enviada', `La publiqué en *${await groupLabel(config.groups.admin, sock)}*.`));
      }
      if (!owner && (!isGroup || chatId !== config.groups.admin
        || !await groupAdminCheck(sock, chatId, senderId))) {
        return reply(dialog.denied('Solo para administradores', 'Esta ayuda es para los administradores del grupo administrativo.'));
      }
      return reply(HELP);
    }

    const [, action = '', ...args] = body.trim().split(/\s+/);
    const verb = commandName(action);
    if (!owner && (!isGroup || chatId !== config.groups.admin
      || !await groupAdminCheck(sock, chatId, senderId))) {
      return reply(dialog.denied('Solo para administradores', isGroup && chatId === config.groups.admin
        ? 'Estos controles los usan los administradores de este grupo.'
        : 'Estos controles se usan desde el grupo administrativo.'));
    }
    if (!['estado', 'status', 'denuncias', 'reportes', 'resolver', 'silencio', 'silence', 'dessilence', 'ban', 'deban'].includes(verb)) {
      return reply(HELP);
    }
    if (verb === 'denuncias' || verb === 'reportes') return listReports(sock, reply);

    if (verb === 'estado' || verb === 'status') {
      const primary = config.groups.primary;
      const summary = primary
        ? await dataStore.moderationSummary(primary, now() - 24 * 60 * 60 * 1000)
        : null;
      const lines = [
        '*🧰 Estado de la moderación*',
        '',
        `› Grupo principal: ${await groupLabel(primary, sock)}`,
        `› Grupo administrativo: ${await groupLabel(config.groups.admin, sock)}`,
        `› Propietario: ${config.identity.ownerNumber ? 'configurado' : 'sin configurar'}`,
      ];
      if (summary) lines.push(
        '',
        '*Ahora mismo*',
        `› Denuncias pendientes: ${summary.openReports}`,
        `› Personas en silencio: ${summary.activeSilences}`,
        `› Bloqueos de comandos: ${summary.activeBans}`,
        '',
        '*Últimas 24 horas*',
        `› Denuncias: ${summary.recentReports}`,
        `› Advertencias: ${summary.recentWarnings}`,
      );
      if (summary?.openReports) lines.push('', 'Revísalas con `#admin denuncias`.');
      return reply(lines.join('\n'));
    }

    if (verb === 'resolver') {
      return resolveReport(sock, reply, senderId, owner, args[0], String(args[1] || '').toLowerCase());
    }

    const primary = config.groups.primary;
    if (!primary) return reply(NO_PRIMARY);
    if (verb === 'silencio' || verb === 'silence') {
      const reason = args.slice(2).join(' ').trim().slice(0, 500);
      if (!args[1]) return reply(dialog.usage('Cómo silenciar a alguien', [['#admin silencio @persona tiempo motivo']], 'Ejemplo: `#admin silencio @persona 30m spam`\nTiempos: `30m`, `2h`, `1d`, `1w` o `permanente`.'));
      let duration;
      try { duration = parseDuration(args[1]); } catch (error) { return reply(dialog.warn('Revisa el tiempo', error.message)); }
      if (!reason) return reply(dialog.warn('Falta el motivo', `Añádelo al final. Ejemplo: \`#admin silencio @persona ${args[1]} spam\``));
      let target;
      try { target = await resolveTarget(sock, primary, message, owner); } catch (error) { return reply(dialog.warn('No se aplicó nada', error.message)); }
      const canDelete = await botAdminCheck(sock, primary);
      if (!owner && !canDelete) {
        return reply(dialog.warn('SHADOW no administra el grupo principal', 'Para borrar mensajes, nombra administrador a SHADOW en ese grupo.'));
      }
      await dataStore.addModerationRule(primary, {
        targetJid: target.jid, type: 'silence', reason, actorJid: senderId, actorOwner: owner,
        source: owner ? 'owner-admin-group' : 'admin-group',
        expiresAt: duration === null ? null : now() + duration,
      });
      return reply(dialog.ok('Persona silenciada', [`› Persona: ${personOf(target)}`, `› Tiempo: ${durationText(args[1])}`, `› Motivo: ${reason}`, !canDelete && '\n⚠️ Sus mensajes no se borrarán hasta que SHADOW sea administrador del grupo principal.']));
    }

    if (verb === 'dessilence') {
      let target;
      try { target = await resolveTarget(sock, primary, message, true); } catch (error) { return reply(dialog.warn('No se aplicó nada', error.message)); }
      const result = await dataStore.revokeModerationRules(primary, target.ids, 'silence', { owner, revokedBy: senderId });
      return reply(result.remaining
        ? dialog.denied('El silencio sigue activo', 'Lo aplicó el propietario del bot y solo esa persona puede retirarlo.')
        : result.revoked ? dialog.ok('Silencio retirado', `${personOf(target)} ya puede volver a escribir.`) : dialog.info('No estaba en silencio', `${personOf(target)} puede escribir con normalidad.`));
    }

    let target;
    try { target = await resolveTarget(sock, primary, message, owner || verb === 'deban'); } catch (error) { return reply(dialog.warn('No se aplicó nada', error.message)); }
    let scopes;
    try { scopes = parseScopes(args.slice(1), registry); } catch (error) { return reply(dialog.warn('Revisa los comandos', error.message)); }
    const scopeText = scopes.includes('all') ? 'todos los comandos' : scopes.map(scope => `\`${scope}\``).join(', ');
    if (verb === 'ban') {
      for (const scope of scopes) {
        await dataStore.addModerationRule(primary, {
          targetJid: target.jid, type: 'ban', scope, reason: 'Restricción aplicada desde el grupo administrativo',
          actorJid: senderId, actorOwner: owner, source: owner ? 'owner-admin-group' : 'admin-group',
        });
      }
      return reply(dialog.ok('Comandos bloqueados', [`› Persona: ${personOf(target)}`, `› No podrá usar: ${scopeText}`]));
    }
    const result = await dataStore.revokeModerationRules(primary, target.ids, 'ban', {
      owner, revokedBy: senderId, scopes: scopes.includes('all') ? null : scopes,
    });
    return reply(result.remaining
      ? dialog.denied('Aún quedan bloqueos', 'Los aplicó el propietario del bot y solo esa persona puede retirarlos.')
      : result.revoked ? dialog.ok('Bloqueo retirado', `${personOf(target)} ya puede volver a usar ${scopeText}.`) : dialog.info('No había bloqueos', `${personOf(target)} no tenía bloqueado eso.`));
  }

  return {
    id: 'admin-control',
    command: '#admin',
    aliases: ['#comandos-admin', '#ticket'],
    module: 'admin',
    handler,
  };
}

module.exports = createAdminControlPlugin();
module.exports.createAdminControlPlugin = createAdminControlPlugin;
module.exports.ADMIN_HELP = HELP;
