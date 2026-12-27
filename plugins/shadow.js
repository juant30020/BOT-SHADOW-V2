'use strict';

const { pluginHealth } = require('../core/pluginCatalog');
const { persistenceStats } = require('../utils/persistence');
const { identity } = require('../services/identity');
const { participantDisplayName } = require('../utils/moderation');
const { dialog } = require('../core/dialogService');

let restartHandler = null;
let statusProvider = null;

function setStatusProvider(provider) {
  statusProvider = typeof provider === 'function' ? provider : null;
}

function uptimeText(seconds) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [days && `${days} d`, (days || hours) && `${hours} h`, `${minutes} min`].filter(Boolean).join(' ');
}

/** Diagnóstico con datos medidos en este momento; nada de lo que muestra es decorativo. */
function realStatus() {
  const modules = pluginHealth();
  const broken = modules.filter(item => !item.ok);
  const saving = persistenceStats();
  const people = identity.stats();
  const live = statusProvider?.() || {};
  return {
    healthy: !broken.length && !saving.failing,
    lines: [
      `› Encendido desde hace: ${uptimeText(process.uptime())}`,
      `› Memoria en uso: ${Math.round(process.memoryUsage().rss / 1_048_576)} MB`,
      `› Módulos: ${modules.length - broken.length} de ${modules.length} funcionando${broken.length ? `. Con fallos: ${broken.map(item => item.name).join(', ')}` : ''}`,
      `› Tareas en espera: ${Number(live.queued) || 0}`,
      `› Reconexiones a WhatsApp: ${Number(live.reconnects) || 0}`,
      `› Datos: ${saving.failing ? `${saving.failing} archivos SIN PODER GUARDARSE` : 'guardándose sin errores'}`,
      `› Personas con nombre conocido: ${people.named} de ${people.people}`,
    ],
  };
}

function setRestartHandler(handler) {
  restartHandler = typeof handler === 'function' ? handler : null;
}

function gameCard(participant, index) {
  const known = participantDisplayName({ notify: participant?.notify, name: participant?.name, id: participant?.id });
  const name = known.startsWith('+') || known === 'número no disponible' ? '' : known.slice(0, 60);
  const displayName = name || `Participante ${index + 1}`;
  const id = typeof participant?.id === 'string'
    ? participant.id.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100)
    : '';
  const phoneNumber = typeof participant?.phoneNumber === 'string'
    ? participant.phoneNumber
    : /@(s\.whatsapp\.net|c\.us)$/.test(id)
      ? id.slice(0, id.lastIndexOf('@')).split(':')[0]
      : 'No disponible';

  return [
    '*SHADOW // PARTICIPANTE DETECTADO*',
    `› Participante: ${displayName}`,
    `› Número: ${phoneNumber}`,
    `› ID: ${id || 'No disponible'}`
  ].join('\n');
}

async function handler(message, sock, reply, isGroup, body) {
  const action = String(body || '').trim().split(/\s+/)[1]?.toLowerCase() || '';
  if (action === 'estado' || action === 'status') {
    const status = realStatus();
    return reply([status.healthy ? '*✅ SHADOW funciona bien*' : '*⚠️ SHADOW tiene fallos*', '', ...status.lines, ...(status.healthy ? [] : ['', 'Abre *Diagnósticos* en el panel para ver qué ocurre.'])].join('\n'));
  }
  if (action === 'reiniciar') {
    if (!restartHandler) return reply(dialog.error('No disponible todavía', 'El bot aún está arrancando. Inténtalo de nuevo en unos segundos.'));
    await reply(dialog.title('⏳', 'Reiniciando SHADOW', 'Vuelvo en unos segundos. Tu sesión y tus ajustes se conservan.'));
    return restartHandler();
  }
  if (action === 'scan') {
    const status = realStatus();
    await reply([
      '*SHADOW // DEEP SYSTEM SCAN*',
      '',
      'Análisis en marcha, jefe.',
      '',
      ...status.lines,
      '',
      status.healthy ? 'Todo en orden. Ningún fallo.' : 'Hay fallos que requieren tu atención. Abre *Diagnósticos* en el panel.',
    ].join('\n'));
    if (!isGroup) return reply(dialog.info('Fichas solo en grupos', 'Usa `#shadow scan` dentro de un grupo para ver las fichas de sus participantes.'));
    if (typeof sock?.groupMetadata !== 'function') {
      return reply(dialog.error('No pude leer el grupo', 'WhatsApp no entregó la lista de participantes. Inténtalo de nuevo en un minuto.'));
    }

    await reply('*SHADOW // RECOPILANDO INFORMACIÓN*\n\nEnviaré una ficha por cada participante.');
    const metadata = await sock.groupMetadata(message.key.remoteJid);
    const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
    for (const [index, participant] of participants.entries()) {
      await sock.sendMessage(message.key.remoteJid, { text: gameCard(participant, index) });
    }
    return;
  }
  const status = realStatus();
  return reply([
    '*SHADOW // BLACK PROTOCOL*',
    '',
    status.healthy ? 'Buenas, jefe. Todo funciona.' : 'Buenas, jefe. Respondo, pero hay fallos que debes ver.',
    '',
    ...status.lines,
    '',
    'Da la orden, jefe.',
    '› `#shadow estado` — solo los datos',
    '› `#shadow scan` — análisis y fichas del grupo',
    '› `#shadow reiniciar` — reiniciar el bot',
  ].join('\n'));
}

module.exports = {
  id: 'shadow',
  command: '#shadow',
  aliases: [],
  ownerOnly: true,
  handler,
  setRestartHandler,
  setStatusProvider,
};
