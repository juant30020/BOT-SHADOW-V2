'use strict';

const { commandName } = require('../core/commandRegistry');
const { integrationStore } = require('../config/integration');
const { downloadErrorText, downloadService, PLATFORM_LABELS } = require('../services/downloadService');
const { dialog } = require('../core/dialogService');
const { notifications } = require('../notifications/service');
const { sendReaction } = require('../utils/common');

const downloadObservers = new Set();

function subscribeDownloadEvents(fn) {
  if (typeof fn !== 'function') return () => {};
  downloadObservers.add(fn);
  return () => downloadObservers.delete(fn);
}

function emitDownloadEvent(event) {
  for (const fn of downloadObservers) {
    try { fn(event); } catch {}
  }
}

const COMMANDS = ['play', 'spotify', 'ytmp3', 'ytmp4', 'soundcloud', 'tiktok', 'instagram', 'facebook', 'pinterest', 'twitter'];
const ALIASES = {
  play: [],
  spotify: [],
  ytmp3: [],
  ytmp4: [],
  soundcloud: [],
  tiktok: [],
  instagram: [],
  facebook: [],
  pinterest: [],
  twitter: [],
};

const platformOf = command => (['play', 'ytmp3', 'ytmp4'].includes(command) ? 'youtube' : command);

async function handler(message, sock, reply, isGroup, body) {
  const token = body.trim().split(/\s+/, 1)[0];
  const command = commandName(token);
  const input = body.trim().slice(token.length).trim();
  if (!input) {
    const prefix = message?.effectivePrefix || integrationStore.get().prefixes[0];
    const forms = {
      play: [['play nombre de la canción', 'envía el audio']],
      ytmp3: [['ytmp3 enlace de YouTube', 'envía el audio'], ['ytmp3 nombre de la canción', 'la busca y envía el audio']],
      ytmp4: [['ytmp4 enlace de YouTube', 'envía el video'], ['ytmp4 nombre del video', 'lo busca y envía el video']],
    }[command] || [[`${command} enlace`]];
    return reply(dialog.usage(`Descargar de ${PLATFORM_LABELS[platformOf(command)]}`, forms.map(([form, detail]) => [prefix + form, detail]),
      forms.length === 1 && command !== 'play' ? 'En la app, toca *Compartir* y luego *Copiar enlace*.' : null));
  }
  const startedAt = Date.now();
  const chatId = message?.key?.remoteJid || null;
  const senderId = message?.key?.participant || chatId || null;
  const platform = platformOf(command);
  const operationId = `download:${chatId || 'unknown'}:${message?.key?.id || Date.now()}`;
  const publish = data => emitDownloadEvent({
    operationId,
    kind: 'download',
    chatId,
    senderId,
    platform,
    command,
    queryOrUrl: input,
    ...data,
  });
  publish({ status: 'running', progress: 5, stage: 'Preparando descarga' });
  try {
    const files = await downloadService.download(command, input, {
      onProgress: progress => publish({ status: 'running', ...progress }),
    });
    const totalBytes = files.reduce((sum, f) => sum + (f.buffer?.length || 0), 0);
    publish({ title: files[0]?.title || null, sizeBytes: totalBytes, status: 'running', progress: 98, stage: 'Enviando resultado' });
    for (const file of files) {
      if (file.type === 'audio') {
        await sock.sendMessage(message.key.remoteJid, {
          audio: file.buffer,
          mimetype: file.mime,
          fileName: file.filename,
          ptt: false,
        }, { quoted: message });
      } else if (file.type === 'video') {
        await sock.sendMessage(message.key.remoteJid, {
          video: file.buffer,
          mimetype: file.mime,
          caption: file.title,
        }, { quoted: message });
      } else {
        await sock.sendMessage(message.key.remoteJid, {
          image: file.buffer,
          mimetype: file.mime,
          caption: file.title,
        }, { quoted: message });
      }
    }
    publish({ title: files[0]?.title || null, sizeBytes: totalBytes, status: 'ok', progress: 100, stage: 'Resultado enviado', latencyMs: Date.now() - startedAt });
    if (files.failedCount) {
      await reply(dialog.info(`Envié ${files.length} de ${files.length + files.failedCount}`, files.failedCount === 1 ? 'Un archivo no estaba disponible.' : `${files.failedCount} archivos no estaban disponibles.`));
    }
  } catch (error) {
    await sendReaction(sock, message, '❌');
    publish({
      status: 'error',
      progress: 100,
      stage: 'Falló',
      errorMessage: error.message,
      latencyMs: Date.now() - startedAt,
    });
    notifications.notify('downloads', `Falló una descarga con #${command}: ${error.message}`, { key: `download:${command}:${error.status || error.name}`, chatId });
    return reply(dialog.error('No se pudo descargar', downloadErrorText(error)));
  }
}

module.exports = {
  plugins: COMMANDS.map(command => ({
    id: command,
    command: `#${command}`,
    aliases: ALIASES[command],
    module: 'downloads',
    heavy: true,
    handler,
  })),
  subscribeDownloadEvents,
};
