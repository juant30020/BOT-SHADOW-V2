const logger = require('../utils/logger');

let relinkHandler = null;

function setRelinkHandler(handler) {
  relinkHandler = typeof handler === 'function' ? handler : null;
}
const { integrationStore } = require('../config/integration');
const { commandName } = require('../core/commandRegistry');
const {
  getSetting, setSetting, allowGroup, removeGroup, STICKER_SECONDS, stickerSeconds,
} = require('../config/settings');
const { cachedGroupList } = require('../utils/groupCache');

const OPTIONS = {
  '#grupos': {
    key: 'groups',
    name: 'grupos',
    on: '*✅ Grupos activados*\n\nEl bot vuelve a responder en los grupos.',
    off: '*✅ Grupos desactivados*\n\nEl bot dejará de responder en los grupos. Tú puedes seguir usándolo en todos.',
    states: ['Activo ✅', 'Inactivo ❌'],
    already: {
      on: '*ⓘ Sin cambios*\n\nEl bot ya estaba activado en grupos.',
      off: '*ⓘ Sin cambios*\n\nEl bot ya estaba desactivado en grupos.',
    },
  },
  '#privado': {
    key: 'private',
    name: 'chats privados',
    on: '*✅ Chats privados activados*\n\nCualquier persona puede escribirle al bot por privado.',
    off: '*✅ Chats privados desactivados*\n\nEl bot dejará de responder por privado. Tú puedes seguir usándolo.',
    states: ['Activo ✅', 'Inactivo ❌'],
    already: {
      on: '*ⓘ Sin cambios*\n\nEl bot ya estaba activado en chats privados.',
      off: '*ⓘ Sin cambios*\n\nEl bot ya estaba desactivado en chats privados.',
    },
  },
  '#limite': {
    key: 'rateLimit',
    name: 'límites de uso',
    on: '*✅ Límites activados*\n\nCada persona tendrá que esperar un poco entre comandos. Así el bot no se satura.',
    off: '*✅ Límites desactivados*\n\nYa no hay espera entre comandos.\n\n'
      + '*Protección del número:* se mantiene un máximo de 10 comandos cada 10 segundos por persona.\n\n'
      + '_Para volver a activarlos:_ `#limite on`',
    states: ['Activados ✅', 'Desactivados ❌'],
    already: {
      on: '*ⓘ Sin cambios*\n\nLos límites de comandos ya estaban activados.',
      off: '*ⓘ Sin cambios*\n\nLos límites de comandos ya estaban desactivados.\n\n_Para activarlos:_ `#limite on`',
    },
  },
};

function optionStatus(name, opt, on, prefix = '#') {
  const cmd = `${prefix}${name}`;
  return [
    `*⚙️ Estado de ${opt.name}*`,
    '',
    `› Estado: ${opt.states[on ? 0 : 1]}`,
    '',
    `› \`${cmd} on\` — Activar.`,
    `› \`${cmd} off\` — Desactivar.`,
  ].join('\n');
}

async function fetchGroups(sock) {
  const all = Object.values(await cachedGroupList(sock));
  return all
    .map((g) => ({ id: g.id, name: g.subject || 'Sin nombre' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

async function listGroups(sock, reply) {
  const groups = await fetchGroups(sock);
  if (!groups.length) return reply('*ⓘ No hay grupos*\n\nEl bot no está en ningún grupo.');
  const allowed = getSetting('allowedGroups');
  const lines = groups.map((g, i) => `${i + 1}. ${g.name}${allowed.includes(g.id) ? ' ✅' : ''}`);
  let footer = allowed.length
    ? '_✅ = Grupo permitido._\n\n› `#permitir <número>` — Habilitar un grupo.\n› `#quitar <número>` — Quitar un grupo.'
    : '*Estado:* Todos los grupos habilitados.\n\nUsa `#permitir <número>` para limitar el acceso a los grupos que elijas.';
  if (getSetting('groups') === false) footer = '*Estado:* Ningún grupo habilitado.\n\nUsa `#grupos on` para activar el bot en grupos.';
  return reply([`*👥 Grupos del bot: ${groups.length}*`, '', ...lines, '', footer].join('\n'));
}

async function pickGroup(sock, reply, message, isGroup, arg, cmd) {
  if (!arg) {
    if (!isGroup) {
      await reply(`*ⓘ Selecciona un grupo*\n\n› Ejemplo: \`${cmd} 1\`\n\nConsulta los números disponibles con \`#listagrupos\`.`);
      return null;
    }
    const id = message.key.remoteJid;
    const found = (await fetchGroups(sock)).find((g) => g.id === id);
    return found || { id, name: 'este grupo' };
  }
  const n = Number(arg);
  const groups = await fetchGroups(sock);
  if (!Number.isInteger(n) || n < 1 || n > groups.length) {
    await reply('*⚠️ Grupo no encontrado*\n\nNo existe un grupo con ese número. Consulta `#listagrupos`.');
    return null;
  }
  return groups[n - 1];
}

async function permit(sock, reply, message, isGroup, arg) {
  const group = await pickGroup(sock, reply, message, isGroup, arg, '#permitir');
  if (!group) return;
  const first = !getSetting('allowedGroups').length;
  if (!allowGroup(group.id)) return reply(`*ⓘ Sin cambios*\n\nEl grupo *${group.name}* ya estaba permitido.`);
  return reply(first
    ? `*✅ Acceso restringido a un grupo*\n\n› Grupo permitido: ${group.name}\n\nEl bot dejará de responder en los demás grupos.`
    : `*✅ Grupo permitido*\n\n› Grupo: ${group.name}\n\nEl bot también responderá en este grupo.`);
}

async function remove(sock, reply, message, isGroup, arg) {
  const group = await pickGroup(sock, reply, message, isGroup, arg, '#quitar');
  if (!group) return;
  if (!removeGroup(group.id)) return reply(`*ⓘ Sin cambios*\n\nEl grupo *${group.name}* no estaba en la lista de grupos permitidos.`);
  return reply(getSetting('allowedGroups').length
    ? `*✅ Grupo deshabilitado*\n\n› Grupo: ${group.name}\n\nEl bot dejará de responder en este grupo.`
    : `*✅ Grupo eliminado de la lista*\n\n› Grupo: ${group.name}\n\nNo quedan grupos seleccionados. El bot vuelve a funcionar en todos los grupos.`);
}

const MAX_PACK_TEXT = 60;

const PACK_USAGE = [
  '*✏️ Nombre y autor de los stickers*',
  '',
  '*Nombre y autor:*',
  '`#paquete "nombre" "autor"`',
  '_Ejemplo:_ `#paquete "Mis stickers" "Juan"`',
  '',
  '*Autor automático (nombre de quien crea el sticker):*',
  '`#paquete "Mis stickers" +n`',
  '',
  '*Sin autor:*',
  '`#paquete "Mis stickers"`',
  '',
  '*Volver a los originales:*',
  '`#paquete reset`',
].join('\n');

const NAME_EMPTY = '*⚠️ Nombre vacío*\n\nEl nombre del paquete no puede quedar vacío.';
const NAME_TOO_LONG = `*⚠️ Nombre demasiado largo*\n\nEl nombre del paquete admite hasta ${MAX_PACK_TEXT} letras.`;
const packSaved = (name, author) => `*✅ Paquete actualizado*\n\n› Paquete: ${name}\n› Autor: ${author}\n\n_Se aplicará a los stickers nuevos._`;

function setPack(reply, body) {
  const token = body.trim().split(/\s+/, 1)[0];
  const rest = body.trim().slice(token.length).trim();
  if (rest.toLowerCase() === 'reset') {
    setSetting('packName', null);
    setSetting('packAuthor', null);
    return reply('*✅ Paquete restablecido*\n\nLos stickers nuevos volverán a utilizar el nombre del paquete y el autor predeterminados.');
  }
  const withCreator = rest.match(/^[“"]([^“”"]+)[”"]\s+\+n\s*$/i);
  if (withCreator) {
    const name = withCreator[1].trim();
    if (!name) return reply(NAME_EMPTY);
    if (name.length > MAX_PACK_TEXT) return reply(NAME_TOO_LONG);
    setSetting('packName', name);
    setSetting('packAuthor', null);
    return reply(packSaved(name, 'nombre de quien crea el sticker.'));
  }
  const onlyName = rest.match(/^[“"]([^“”"]+)[”"]\s*$/);
  if (onlyName) {
    const name = onlyName[1].trim();
    if (!name) return reply(NAME_EMPTY);
    if (name.length > MAX_PACK_TEXT) return reply(NAME_TOO_LONG);
    setSetting('packName', name);
    setSetting('packAuthor', '');
    return reply(packSaved(name, 'sin autor.'));
  }
  const match = rest.match(/^[“"]([^“”"]+)[”"]\s+[“"]([^“”"]+)[”"]\s*$/);
  if (!match) return reply(PACK_USAGE);
  const [name, author] = [match[1].trim(), match[2].trim()];
  if (!name || !author) return reply('*⚠️ Campos vacíos*\n\nEl nombre y el autor no pueden quedar vacíos.');
  if (name.length > MAX_PACK_TEXT || author.length > MAX_PACK_TEXT) {
    return reply(`*⚠️ Nombre o autor demasiado largo*\n\nEl nombre y el autor admiten hasta ${MAX_PACK_TEXT} letras cada uno.`);
  }
  setSetting('packName', name);
  setSetting('packAuthor', author);
  return reply(packSaved(name, author));
}

function durationStatus() {
  const own = stickerSeconds(true);
  const forAll = getSetting('longForAll') === true;
  return [
    '*⚙️ Duración de los stickers de video*',
    '',
    `› Propietario: hasta ${own} s.`,
    `› Los demás: hasta ${stickerSeconds(false)} s.`,
    '',
    '*Cambiarla*',
    `› \`#duracion <segundos>\` — la tuya (de ${STICKER_SECONDS.min} a ${STICKER_SECONDS.max} s).`,
    forAll
      ? `› \`#duracion todos off\` — los demás vuelven a ${STICKER_SECONDS.member} s.`
      : `› \`#duracion todos on\` — los demás también podrán hasta ${own} s.`,
    '',
    '_Cuanto más largo es el sticker, menor es su calidad: WhatsApp no admite más de 1 MB._',
  ].join('\n');
}

function setDuration(reply, arg, arg2) {
  if (!arg) return reply(durationStatus());
  if (arg === 'todos') {
    if (arg2 !== 'on' && arg2 !== 'off') return reply(durationStatus());
    const on = arg2 === 'on';
    if ((getSetting('longForAll') === true) === on) {
      return reply(on
        ? `*ⓘ Sin cambios*\n\nLos demás ya podían crear stickers de hasta ${stickerSeconds(false)} s, igual que tú.`
        : `*ⓘ Sin cambios*\n\nLos demás ya tenían un límite de ${stickerSeconds(false)} s.`);
    }
    setSetting('longForAll', on);
    return reply(on
      ? `*✅ Duración ampliada para todos*\n\nLos demás también podrán crear stickers de video de hasta *${stickerSeconds(false)} s*.\n\n_Para restablecer el límite a ${STICKER_SECONDS.member} s:_ \`#duracion todos off\``
      : `*✅ Duración restablecida*\n\nLos stickers de video de los demás vuelven a durar como máximo *${stickerSeconds(false)} s*.\n\n_Para darles tu misma duración:_ \`#duracion todos on\``);
  }
  const n = /^\d+s?$/.test(arg) ? parseInt(arg, 10) : NaN;
  if (!(n >= STICKER_SECONDS.min && n <= STICKER_SECONDS.max)) {
    return reply(`*⚠️ Duración inválida*\n\nEscribe un número entre ${STICKER_SECONDS.min} y ${STICKER_SECONDS.max} segundos.\n\n_Ejemplo:_ \`#duracion 20\``);
  }
  setSetting('stickerSeconds', n);
  return reply([
    '*✅ Duración actualizada*',
    '',
    `› Propietario: hasta ${n} s.`,
    `› Los demás: hasta ${stickerSeconds(false)} s.`,
  ].join('\n'));
}

const handler = async (message, sock, reply, isGroup, body) => {
  const prefix = integrationStore.get().prefixes[0];
  const token = body.trim().split(/\s+/, 1)[0];
  const cmd = commandName(token);
  const [ , rawArg, rawArg2] = body.trim().split(/\s+/);
  const arg = rawArg?.toLowerCase();
  const arg2 = rawArg2?.toLowerCase();
  if (cmd === 'paquete') return setPack(reply, body);
  if (cmd === 'menu-owner') {
    return require('./menu').handler(message, sock, reply, isGroup, '#menu propietario', true);
  }
  if (cmd === 'revincular') {
    if (!relinkHandler) return reply('*❌ No disponible todavía*\n\nEl bot aún está arrancando. Inténtalo de nuevo en unos segundos.');
    if (arg !== 'confirmar') {
      return reply('*⚠️ ¿Revincular WhatsApp?*\n\nEl bot *dejará de responder* hasta que escanees un código QR nuevo en el panel. Hazlo solo si tienes el panel a mano.\n\nAntes se guarda una copia de la sesión actual.\n\n› `#revincular confirmar` — continuar');
    }
    await reply('*🔐 Revinculando WhatsApp*\n\nDejo de responder ahora. Abre el panel, entra en *WhatsApp y conexiones* y escanea el código QR.');
    return relinkHandler();
  }
  if (cmd === 'duracion' || cmd === 'duración') return setDuration(reply, arg, arg2);
  const groupCmd = { listagrupos: listGroups, permitir: permit, quitar: remove }[cmd];
  if (groupCmd) {
    try {
      return await groupCmd(sock, reply, message, isGroup, arg);
    } catch (e) {
      logger.error(`Error en ${cmd}: ${e?.stack || e}`);
      return reply('*❌ No se pudo leer la lista de grupos*\n\nWhatsApp no respondió. Inténtalo de nuevo en un minuto.');
    }
  }
  const opt = OPTIONS[`#${cmd}`];
  if (arg === 'on' || arg === 'off') {
    if ((getSetting(opt.key) !== false) === (arg === 'on')) return reply(opt.already[arg]);
    setSetting(opt.key, arg === 'on');
    return reply(opt[arg]);
  }
  return reply(optionStatus(cmd, opt, getSetting(opt.key) !== false, prefix));
};

module.exports = {
  command: '#grupos',
  aliases: ['#privado', '#limite', '#listagrupos', '#permitir', '#quitar', '#paquete', '#duracion', '#duración', '#menu-owner', '#revincular'],
  ownerOnly: true,
  handler,
  setRelinkHandler,
};
