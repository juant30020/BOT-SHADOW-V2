'use strict';

const { isOwnerMessage } = require('../config/owner');
const { integrationStore } = require('../config/integration');
const { unwrapMessage } = require('../utils/common');
const { PurgaService, duration } = require('../purga/service');
const { groupLabel } = require('../utils/groupCache');

function senderId(message) { return message?.key?.participant || message?.key?.remoteJid || ''; }
function mentionedJid(message) {
  let current = message?.message;
  for (let depth = 0; current && depth < 6; depth++) {
    for (const value of Object.values(current)) {
      const jid = value?.contextInfo?.mentionedJid?.[0];
      if (jid) return jid;
    }
    current = unwrapMessage(current);
  }
  return null;
}
function help(prefix = '#') {
  return [
    '[ LA PURGA / CONSOLA DEL PROPIETARIO ]',
    '',
    'Durante 24 horas se registra quién escribe en el grupo principal. Al terminar llega la lista de quienes no escribieron. *No expulsa a nadie.*',
    '',
    '*Ronda*',
    `› \`${prefix}purga\` — iniciar ahora`,
    `› \`${prefix}purga estado\` — cómo va`,
    `› \`${prefix}purga finalizar confirmar\` — cerrar antes de tiempo`,
    `› \`${prefix}purga cancelar\` — anular la ronda`,
    '',
    '*Informes*',
    `› \`${prefix}purga reporte\` — informe al grupo administrativo`,
    `› \`${prefix}purga reporte publico\` — cifras al grupo principal`,
    `› \`${prefix}purga salvados\` — quiénes escribieron`,
    `› \`${prefix}purga inactivos\` — quiénes no`,
    `› \`${prefix}purga historial\` — todo lo ocurrido`,
    '',
    '*Avisos y personas*',
    `› \`${prefix}purga aviso\` — recordatorio al grupo`,
    `› \`${prefix}purga aviso texto tu mensaje\` — con tus palabras`,
    `› \`${prefix}purga excluir @persona\` — no contarla`,
    '',
    '*Grupos*',
    `› \`${prefix}purga grupos\` — ver los vinculados`,
    `› \`${prefix}purga vincular principal\` — el grupo de la ronda`,
    `› \`${prefix}purga vincular admin\` — donde llegan los informes`,
  ].join('\n');
}

function createPurgaPlugin({
  store = integrationStore,
  isOwnerCheck = isOwnerMessage,
  initialService = new PurgaService(),
} = {}) {
  let service = initialService;

  function authorized(message, owner) {
    const sender = senderId(message);
    return !!owner && isOwnerCheck(message.key, sender);
  }

  async function handler(message, sock, reply, isGroup, body, owner) {
    const prefix = store.get().prefixes[0];
    const firstToken = String(body || '').trim().split(/\s+/, 1)[0];
    if (firstToken && firstToken.toLowerCase() !== `${prefix}purga`) {
      return reply(`[ BLOQUEO DE SEGURIDAD ]\nEste comando solo acepta el prefijo global del bot. Escribe \`${prefix}purga\`.`);
    }
    if (!authorized(message, owner)) return reply('[ BLOQUEO DE SEGURIDAD ]\nSolo el propietario autorizado puede dirigir LA PURGA.');
    await service.setSocket(sock);
    const words = body.trim().split(/\s+/); const action = (words[1] || '').toLowerCase(); const option = (words[2] || '').toLowerCase();
    try {
      if (!action) { const event = await service.start(senderId(message).replace(/:\d+@/, '@').split('@')[0], sock); return reply(`[ LA PURGA / RONDA ${event.id} INICIADA ]\n\nTermina en 24 horas y ya avisé al grupo principal. Quien entre a partir de ahora no cuenta.\n\n› \`${prefix}purga estado\` — ver cómo va\n› \`${prefix}purga cancelar\` — anularla`); }
      if (action === 'ayuda') return reply(help(prefix));
      if (action === 'vincular') {
        if (!isGroup || !['principal', 'admin'].includes(option)) return reply(`[ VINCULAR UN GRUPO ]\n\nEscríbelo *dentro del grupo*:\n› \`${prefix}purga vincular principal\` — el grupo de la ronda\n› \`${prefix}purga vincular admin\` — donde llegan los informes`);
        service.link(option, message.key.remoteJid); return reply(`[ GRUPO VINCULADO ]\n\n${option === 'principal' ? 'Las rondas se harán en este grupo.' : 'Los informes privados llegarán a este grupo.'}`);
      }
      if (action === 'grupos') {
        const groups = service.groups();
        return reply(`[ GRUPOS VINCULADOS ]\n\n› Ronda: ${await groupLabel(groups.principal?.jid, sock)}\n› Informes: ${await groupLabel(groups.admin?.jid, sock)}`);
      }
      const event = service.active(); const record = event || service.latest();
      if (action === 'estado') {
        if (!event) return reply(`[ SIN RONDA ACTIVA ]\n\nInicia una con \`${prefix}purga\`.`);
        const report = service.report(event);
        return reply(`[ ESTADO DE LA PURGA / RONDA ${event.id} ]\n\n⏱️ Quedan: ${duration(event.ends_at - Date.now())}\n\n› Participantes: ${report.total}\n› Ya escribieron: ${report.saved}\n› Aún no: ${report.inactive}\n\n_${report.quality.label}_`);
      }
      if (action === 'reporte') {
        if (!record) return reply('[ SIN RONDAS ]\n\nTodavía no se ha hecho ninguna.');
        if (option === 'publico') { await service.send(record.principal_jid, service.publicReport(record)); return reply('[ INFORME ENVIADO ]\n\nPubliqué las cifras generales en el grupo principal, sin nombres.'); }
        await service.send(record.admin_jid, service.privateReport(record)); return reply('[ INFORME ENVIADO ]\n\nEl informe completo está en el grupo administrativo.');
      }
      if (['salvados', 'inactivos', 'lista'].includes(action)) {
        if (!record) return reply('[ SIN RONDAS ]\n\nTodavía no se ha hecho ninguna.');
        const kind = action === 'salvados' ? 'saved' : 'inactive';
        await service.send(record.admin_jid, service.list(record, kind)); return reply('[ LISTA ENVIADA ]\n\nEstá en el grupo administrativo.');
      }
      if (action === 'aviso') {
        if (option === 'texto') { await service.manualNotice('public', body.trim().split(/\s+/).slice(3).join(' ')); return reply('[ AVISO ENVIADO ]\n\nPubliqué tu mensaje en el grupo principal.'); }
        await service.manualNotice(option === 'privado' ? 'private' : 'public'); return reply(`[ AVISO ENVIADO ]\n\nEstá en el grupo ${option === 'privado' ? 'administrativo' : 'principal'}.`);
      }
      if (action === 'excluir') {
        const jid = mentionedJid(message); if (!jid) return reply(`[ EXCLUIR A ALGUIEN ]\n\nMenciona a la persona: \`${prefix}purga excluir @persona\`. No contará en esta ronda.`);
        await service.exclude(jid); return reply('[ PERSONA EXCLUIDA ]\n\nNo contará en esta ronda.');
      }
      if (action === 'cancelar') { await service.cancel(); return reply('[ RONDA CANCELADA ]\n\nAvisé al grupo. Lo registrado hasta ahora queda en el historial.'); }
      if (action === 'finalizar') {
        if (option !== 'confirmar') return reply(`[ CONFIRMACIÓN REQUERIDA ]\n\nVas a cerrar la ronda antes de tiempo y se publicarán los resultados.\n\n› \`${prefix}purga finalizar confirmar\` — continuar`);
        await service.finish(false); return reply('[ RONDA CERRADA ]\n\nPubliqué el resultado en el grupo principal y el informe completo en el administrativo.');
      }
      if (action === 'historial') { if (!record) return reply('[ SIN RONDAS ]\n\nTodavía no se ha hecho ninguna.'); await service.send(record.admin_jid, `[ HISTORIAL / LA PURGA ]\n\n${service.history(record)}`); return reply('[ HISTORIAL ENVIADO ]\n\nEstá en el grupo administrativo.'); }
      return reply(help(prefix));
    } catch (error) { return reply(`[ FALLA CONTROLADA ]\n\n${error.message}`); }
  }

  async function observeMessage(message, sock) { return service.observe(message, sock); }
  async function connectionClosed() { return service.disconnected(); }
  async function connectionOpened(sock) { return service.connected(sock); }
  function setService(next) { service = next; }
  function getService() { return service; }

  return { id: 'purga', command: '#purga', aliases: [], ownerOnly: true, module: 'purga', handler, observeMessage, connectionClosed, connectionOpened, setService, getService };
}

const defaultPlugin = createPurgaPlugin();
module.exports = { ...defaultPlugin, createPurgaPlugin };
