'use strict';

const { downloadContentFromMessage } = require('../utils/baileys');
const { unwrapMessage } = require('../utils/common');
const { hdService } = require('../services/hdService');
const { dialog } = require('../core/dialogService');
const logger = require('../utils/logger');
const { notifications } = require('../notifications/service');

const MAX_INPUT_BYTES = 15 * 1024 * 1024;

function imageTarget(message) {
  const content = unwrapMessage(message?.message);
  if (content?.imageMessage) return content.imageMessage;
  const context = content?.extendedTextMessage?.contextInfo || content?.imageMessage?.contextInfo;
  const quoted = unwrapMessage(context?.quotedMessage);
  return quoted?.imageMessage || null;
}

async function imageBuffer(content) {
  const stream = await downloadContentFromMessage(content, 'image');
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_INPUT_BYTES) throw new Error('La imagen debe pesar menos de 15 MB.');
    chunks.push(Buffer.from(chunk));
  }
  if (!size) throw new Error('No se pudo leer la imagen.');
  return Buffer.concat(chunks, size);
}

async function handler(message, sock, reply) {
  const target = imageTarget(message);
  if (!target) return reply(dialog.usage('Mejorar una imagen', [['#hd']], 'Escríbelo como texto de una imagen, o respondiendo a una que ya esté en el chat.'));
  try {
    const source = await imageBuffer(target);
    const mime = ['image/png', 'image/webp'].includes(target.mimetype) ? target.mimetype : 'image/jpeg';
    const result = await hdService.upscale(source, { mime });
    await sock.sendMessage(message.key.remoteJid, {
      image: result.buffer,
      mimetype: result.mime,
      caption: '*✅ Imagen mejorada*\nEl doble de resolución.',
    }, { quoted: message });
  } catch (error) {
    logger.warn(`[hd] ${error.message}`);
    // Solo lo que la persona puede corregir se le cuenta tal cual; el resto queda en el registro.
    const known = /15 MB|PNG, JPEG o WebP|leer la imagen/.test(error.message);
    notifications.notify('errors', `No se pudo mejorar una imagen: ${error.message}`, { key: `hd:${error.name || 'Error'}`, chatId: message.key.remoteJid });
    return reply(dialog.error('No se pudo mejorar la imagen', known ? error.message : 'El servicio que las mejora no respondió bien. Inténtalo más tarde.'));
  }
}

module.exports = { id: 'hd', command: '#hd', aliases: ['#mejorar'], module: 'hd', handler, imageTarget, imageBuffer };
