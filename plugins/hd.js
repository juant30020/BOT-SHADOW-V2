'use strict';

const { downloadContentFromMessage } = require('../utils/baileys');
const { unwrapMessage } = require('../utils/common');
const { hdService } = require('../services/hdService');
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
    if (size > MAX_INPUT_BYTES) throw new Error('La imagen supera el límite de 15 MB.');
    chunks.push(Buffer.from(chunk));
  }
  if (!size) throw new Error('No se pudo leer la imagen.');
  return Buffer.concat(chunks, size);
}

async function handler(message, sock, reply) {
  const target = imageTarget(message);
  if (!target) return reply('Envía `#hd` con una imagen o responde a una imagen.');
  try {
    const source = await imageBuffer(target);
    const mime = ['image/png', 'image/webp'].includes(target.mimetype) ? target.mimetype : 'image/jpeg';
    const result = await hdService.upscale(source, { mime });
    await sock.sendMessage(message.key.remoteJid, {
      image: result.buffer,
      mimetype: result.mime,
      caption: 'Imagen mejorada (2x).',
    }, { quoted: message });
  } catch (error) {
    notifications.notify('errors', `HD: ${error.message}`, { key: `hd:${error.name || 'Error'}` });
    return reply(`No se pudo mejorar la imagen: ${error.message}`);
  }
}

module.exports = { id: 'hd', command: '#hd', aliases: ['#mejorar'], module: 'hd', handler, imageTarget, imageBuffer };
