'use strict';

const { commandName } = require('../core/commandRegistry');
const { integrationStore } = require('../config/integration');
const { DownloadError, downloadService } = require('../services/downloadService');
const { notifications } = require('../notifications/service');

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

async function handler(message, sock, reply, isGroup, body) {
  const token = body.trim().split(/\s+/, 1)[0];
  const command = commandName(token);
  const input = body.trim().slice(token.length).trim();
  if (!input) {
    const prefix = integrationStore.get().prefixes[0];
    return reply(command === 'play' || command.startsWith('ytmp')
      ? `Uso: \`${prefix}play nombre de canción\`, \`${prefix}ytmp3 enlace|búsqueda\` o \`${prefix}ytmp4 enlace|búsqueda\`.`
      : `Uso: \`${prefix}${command} enlace\`.`);
  }
  try {
    const files = await downloadService.download(command, input);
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
    if (files.failedCount) await reply(`Se omitieron ${files.failedCount} archivo(s) no disponibles.`);
    if (files.length > 1) await reply(`Se enviaron ${files.length} archivos compatibles.`);
  } catch (error) {
    const messageText = error instanceof DownloadError ? error.userMsg : 'La descarga falló por un error inesperado.';
    notifications.notify('downloads', `Fallo en ${command}: ${error.message}`, { key: `download:${command}:${error.status || error.name}` });
    return reply(`No se pudo descargar: ${messageText}`);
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
};
