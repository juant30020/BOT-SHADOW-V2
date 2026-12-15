'use strict';

const { isOwnerMessage } = require('../config/owner');
const { integrationStore } = require('../config/integration');
const { unwrapMessage } = require('../utils/common');
const { PurgaService } = require('../purga/service');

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
  return `[ LA PURGA / CONSOLA DEL PROPIETARIO ]\n\n` + [
    `${prefix}purga — iniciar evento de 24 h`, `${prefix}purga estado`, `${prefix}purga reporte [publico|privado]`,
    `${prefix}purga salvados | inactivos | lista`, `${prefix}purga aviso [publico|privado|texto <mensaje>]`,
    `${prefix}purga excluir @participante`, `${prefix}purga cancelar`, `${prefix}purga finalizar confirmar`,
    `${prefix}purga historial`, `${prefix}purga vincular principal | admin`, `${prefix}purga grupos`, `${prefix}purga ayuda`,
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
      return reply(`[ BLOQUEO DE SEGURIDAD ]\nEste comando solo acepta el prefijo global configurado, por ejemplo ${prefix}purga.`);
    }
    if (!authorized(message, owner)) return reply('[ BLOQUEO DE SEGURIDAD ]\nSolo el propietario autorizado puede operar LA PURGA.');
    await service.setSocket(sock);
    const words = body.trim().split(/\s+/); const action = (words[1] || '').toLowerCase(); const option = (words[2] || '').toLowerCase();
    try {
      if (!action) { const event = await service.start(senderId(message).replace(/:\d+@/, '@').split('@')[0], sock); return reply(`[ LA PURGA ]\nEvento #${event.id} iniciado. La lista fue congelada.`); }
      if (action === 'ayuda') return reply(help(prefix));
      if (action === 'vincular') {
        if (!isGroup || !['principal', 'admin'].includes(option)) return reply(`Usa este comando dentro del grupo objetivo: \`${prefix}purga vincular principal\` o \`${prefix}purga vincular admin\`.`);
        service.link(option, message.key.remoteJid); return reply(`[ LA PURGA ]\nGrupo ${option} vinculado correctamente.`);
      }
      if (action === 'grupos') {
        const groups = service.groups();
        return reply(`[ GRUPOS VINCULADOS ]\nPrincipal: ${groups.principal?.jid || 'sin vincular'}\nAdministrativo: ${groups.admin?.jid || 'sin vincular'}`);
      }
      const event = service.active(); const record = event || service.latest();
      if (action === 'estado') {
        if (!event) return reply('[ LA PURGA ] No hay un evento activo.');
        const report = service.report(event);
        return reply(`[ ESTADO DE LA PURGA ]\nEvento #${event.id}\nRestante: ${require('../purga/service').duration(event.ends_at - Date.now())}\nParticipantes: ${report.total}\nActivos: ${report.saved}\nSin actividad: ${report.inactive}\n${report.quality.label}`);
      }
      if (action === 'reporte') {
        if (!record) return reply('[ LA PURGA ] No hay eventos registrados.');
        if (option === 'publico') { await service.send(record.principal_jid, service.publicReport(record)); return reply('Reporte público enviado al grupo principal.'); }
        await service.send(record.admin_jid, service.privateReport(record)); return reply('Reporte privado enviado al grupo administrativo.');
      }
      if (['salvados', 'inactivos', 'lista'].includes(action)) {
        if (!record) return reply('[ LA PURGA ] No hay eventos registrados.');
        const kind = action === 'salvados' ? 'saved' : 'inactive';
        await service.send(record.admin_jid, service.list(record, kind)); return reply('Lista privada enviada al grupo administrativo.');
      }
      if (action === 'aviso') {
        if (option === 'texto') { await service.manualNotice('public', body.trim().split(/\s+/).slice(3).join(' ')); return reply('Aviso de texto enviado al grupo principal.'); }
        await service.manualNotice(option === 'privado' ? 'private' : 'public'); return reply(`Aviso ${option === 'privado' ? 'privado' : 'público'} enviado.`);
      }
      if (action === 'excluir') {
        const jid = mentionedJid(message); if (!jid) return reply(`Menciona al participante que deseas excluir: \`${prefix}purga excluir @usuario\`.`);
        await service.exclude(jid); return reply('[ LA PURGA ] Participante marcado como excluido para revisión.');
      }
      if (action === 'cancelar') { await service.cancel(); return reply('[ LA PURGA ] Evento cancelado y archivado.'); }
      if (action === 'finalizar') {
        if (option !== 'confirmar') return reply(`[ CONFIRMACIÓN REQUERIDA ]\nPara cerrar antes de tiempo usa: \`${prefix}purga finalizar confirmar\`.`);
        await service.finish(false); return reply('[ LA PURGA ] Finalización anticipada completada.');
      }
      if (action === 'historial') { if (!record) return reply('[ LA PURGA ] No hay eventos registrados.'); await service.send(record.admin_jid, `[ HISTORIAL / LA PURGA ]\n\n${service.history(record)}`); return reply('Historial enviado al grupo administrativo.'); }
      return reply(help(prefix));
    } catch (error) { return reply(`[ FALLA CONTROLADA ]\n${error.message}`); }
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
