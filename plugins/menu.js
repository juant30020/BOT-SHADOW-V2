'use strict';

const { integrationStore } = require('../config/integration');
const { getPolicyModules } = require('../core/accessControl');
const { commandName, commandPluginKey, commandRegistry } = require('../core/commandRegistry');
const { isChatAllowed, getSetting, stickerSeconds } = require('../config/settings');

const PAGE_SIZE = 12;

const HELP = {
  s: ['multimedia', 'Crea stickers desde imágenes, videos o enlaces.', '#s [texto|enlace]'],
  sticker: ['multimedia', 'Crea stickers desde imágenes, videos o enlaces.', '#sticker'],
  stiker: ['multimedia', 'Crea stickers desde imágenes, videos o enlaces.', '#stiker'],
  's+a': ['multimedia', 'Crea stickers de video con sonido.', '#s+a [enlace]'],
  toimg: ['multimedia', 'Convierte un sticker en imagen.', '#toimg (responde a un sticker)'],
  stickertoimg: ['multimedia', 'Convierte un sticker en imagen.', '#stickertoimg'],
  s2img: ['multimedia', 'Convierte un sticker en imagen.', '#s2img'],
  tomp4: ['multimedia', 'Convierte un sticker animado en video.', '#tomp4'],
  stickertovideo: ['multimedia', 'Convierte un sticker animado en video.', '#stickertovideo'],
  s2mp4: ['multimedia', 'Convierte un sticker animado en video.', '#s2mp4'],
  's-name': ['multimedia', 'Cambia los metadatos de un sticker.', '#s-name "paquete" "autor"'],
  recortar: ['multimedia', 'Adapta un video a formato cuadrado.', '#recortar [barras|blur]'],
  '1:1': ['multimedia', 'Adapta un video a formato cuadrado.', '#1:1'],
  '1x1': ['multimedia', 'Adapta un video a formato cuadrado.', '#1x1'],
  square: ['multimedia', 'Adapta un video a formato cuadrado.', '#square'],
  menu: ['ayuda', 'Muestra los comandos registrados, busca o consulta su ayuda.', '#menu [buscar|pagina|comando]'],
  ayuda: ['ayuda', 'Muestra los comandos registrados, busca o consulta su ayuda.', '#ayuda'],
  help: ['ayuda', 'Muestra los comandos registrados, busca o consulta su ayuda.', '#help'],
  comandos: ['ayuda', 'Muestra los comandos registrados, busca o consulta su ayuda.', '#comandos'],
  purga: ['la purga', 'Administra eventos, reportes y recordatorios de LA PURGA.', '#purga [estado|reporte|aviso|...]'],
  ai: ['inteligencia artificial', 'Consulta al proveedor de IA configurado con memoria de conversación.', '#ai <consulta>'],
  ia: ['inteligencia artificial', 'Alias de consulta a IA.', '#ia <consulta>'],
  hd: ['imagen', 'Mejora una imagen usando el proveedor HD configurado.', '#hd (imagen o respuesta a una imagen)'],
  mejorar: ['imagen', 'Mejora una imagen usando el proveedor HD configurado.', '#mejorar'],
  play: ['descargas', 'Busca una canción o video y descarga el resultado.', '#play <búsqueda>'],
  spotify: ['descargas', 'Procesa enlaces de Spotify compatibles.', '#spotify <enlace>'],
  ytmp3: ['descargas', 'Descarga audio de YouTube por enlace o búsqueda.', '#ytmp3 <enlace|búsqueda>'],
  ytmp4: ['descargas', 'Descarga video de YouTube por enlace o búsqueda.', '#ytmp4 <enlace|búsqueda>'],
  soundcloud: ['descargas', 'Procesa enlaces de SoundCloud compatibles.', '#soundcloud <enlace>'],
  tiktok: ['descargas', 'Descarga contenido de TikTok compatible.', '#tiktok <enlace>'],
  instagram: ['descargas', 'Descarga contenido de Instagram compatible.', '#instagram <enlace>'],
  facebook: ['descargas', 'Descarga contenido de Facebook compatible.', '#facebook <enlace>'],
  pinterest: ['descargas', 'Descarga contenido de Pinterest compatible.', '#pinterest <enlace>'],
  twitter: ['descargas', 'Descarga contenido de X/Twitter compatible.', '#twitter <enlace>'],
  antilink: ['grupo', 'Activa o desactiva la moderación de enlaces en este grupo.', '#antilink on|off'],
  welcome: ['grupo', 'Activa o desactiva los mensajes de bienvenida.', '#welcome on|off'],
  goodbye: ['grupo', 'Activa o desactiva los mensajes de despedida.', '#goodbye on|off'],
  herramienta: ['grupo', 'Configura herramientas independientes del grupo.', '#herramienta <herramienta> on|off'],
  hidetag: ['grupo', 'Menciona a los participantes del grupo.', '#hidetag <mensaje>'],
  kick: ['grupo', 'Expulsa al participante mencionado.', '#kick @participante'],
  add: ['grupo', 'Añade un número internacional al grupo.', '#add <número>'],
  promote: ['grupo', 'Promueve al participante mencionado.', '#promote @participante'],
  demote: ['grupo', 'Retira la administración al participante mencionado.', '#demote @participante'],
  modulo: ['administración', 'Configura módulos globales o la política del grupo.', '#modulo <módulo> on|off'],
  alias: ['administración', 'Añade o restablece un alias personalizado.', '#alias <comando> <alias|reset>'],
  prefijo: ['administración', 'Consulta o modifica el prefijo global.', '#prefijo <prefijo>'],
  grupo: ['administración', 'Vincula o consulta grupos de BOT-SHADOW.', '#grupo vincular|list'],
  permisos: ['administración', 'Consulta la política activa de un grupo.', '#permisos [jid]'],
  adminbot: ['administración', 'Administra autorizaciones de administradores del bot.', '#adminbot add|remove <número>'],
  notificacion: ['administración', 'Consulta o configura categorías de notificación.', '#notificacion <categoría> on|off'],
  proveedor: ['administración', 'Selecciona proveedores independientes de IA y descargas.', '#proveedor ia groq|wakafy|openai-compatible|listar'],
  grupos: ['administración', 'Activa o desactiva el servicio en grupos.', '#grupos on|off'],
  privado: ['administración', 'Activa o desactiva el servicio en chats privados.', '#privado on|off'],
  limite: ['administración', 'Activa o desactiva el límite general de comandos.', '#limite on|off'],
  listagrupos: ['administración', 'Lista los grupos y su estado de acceso.', '#listagrupos'],
  permitir: ['administración', 'Permite el bot en un grupo.', '#permitir [número de grupo]'],
  quitar: ['administración', 'Quita un grupo de la lista permitida.', '#quitar [número de grupo]'],
  paquete: ['administración', 'Personaliza los metadatos predeterminados de stickers.', '#paquete "nombre" "autor"|reset'],
  duracion: ['administración', 'Configura la duración de stickers de video.', '#duracion [segundos|todos on|off]'],
  'duración': ['administración', 'Alias de configuración de duración de stickers.', '#duración [segundos]'],
  'menu-owner': ['administración', 'Muestra la ayuda de comandos exclusivos del propietario.', '#menu-owner'],
};

function canonicalMetadata(token, plugin) {
  return HELP[commandName(token)] || HELP[commandName(plugin.command)] || [
    plugin.module || 'utilidades',
    `Comando registrado en ${plugin.id || plugin.command}.`,
    `${token} [argumentos]`,
  ];
}

function commandItems(registry, { owner, chatId, isGroup, config }) {
  const allowed = new Set(getPolicyModules(chatId, isGroup, config));
  const items = [];
  for (const plugin of registry.plugins) {
    if (plugin.ownerOnly && !owner) continue;
    if (!owner && plugin.module && (config.modules[plugin.module] === false || !allowed.has(plugin.module))) continue;
    const tokens = new Set([
      plugin.command,
      ...(plugin.aliases || []),
      ...(config.aliases[commandPluginKey(plugin)] || []),
    ]);
    for (const token of tokens) {
      if (registry.resolve(token) !== plugin) continue;
      const [category, description, usage] = canonicalMetadata(token, plugin);
      items.push({
        token,
        category,
        description,
        usage,
        plugin,
      });
    }
  }
  return items.sort((a, b) => a.category.localeCompare(b.category, 'es') || a.token.localeCompare(b.token, 'es'));
}

function formatEntry(item, prefixes, config) {
  const aliases = [...new Set([
    ...(item.plugin.aliases || []),
    ...(config.aliases[commandPluginKey(item.plugin)] || []),
  ])].filter(alias => alias !== item.token);
  const access = item.plugin.ownerOnly
    ? 'propietario'
    : item.plugin.module === 'groups'
      ? 'administrador del grupo; algunas acciones requieren que el bot también sea administrador'
      : item.plugin.module
        ? `módulo ${item.plugin.module}`
        : 'según permisos del chat';
  const prefix = prefixes[0];
  const currentUsage = item.usage.replace(/^[.#\/]+/u, prefix);
  return [
    `• *${prefix}${commandName(item.token)}*`,
    `  ${item.description}`,
    `  Uso: \`${currentUsage}\``,
    `  Acceso: ${access}`,
    aliases.length ? `  Alias: ${aliases.map(alias => `${prefix}${commandName(alias)}`).join(', ')}` : '',
    prefixes.length ? `  Prefijo global: ${prefix}` : '',
  ].filter(Boolean).join('\n');
}

function createMenuPlugin({ registry = commandRegistry, store = integrationStore } = {}) {
  async function handler(message, _sock, reply, isGroup, body, owner = false) {
    const chatId = message?.key?.remoteJid || '';
    if (!owner && !isChatAllowed(isGroup, chatId)) {
      return reply('Los comandos están deshabilitados para este chat.');
    }
    const config = store.get();
    const effectivePrefix = message?.effectivePrefix || config.prefixes[0];
    const effectivePrefixes = [effectivePrefix];
    const words = body.trim().split(/\s+/);
    const action = commandName(words[1] || '');
    const query = words.slice(2).join(' ').trim();
    let items = commandItems(registry, { owner, chatId, isGroup, config });
    if (action === 'buscar' || action === 'search') {
      if (!query) return reply(`Escribe qué comando quieres buscar. Ejemplo: \`${effectivePrefix}menu buscar sticker\`.`);
      const needle = query.toLocaleLowerCase();
      items = items.filter(item =>
        `${item.token} ${item.description} ${item.category} ${item.usage}`.toLocaleLowerCase().includes(needle),
      );
      if (!items.length) return reply(`No encontré comandos que coincidan con "${query}".`);
      return reply([
        `*SHADOW · Resultados para "${query}"*`,
        '',
        ...items.slice(0, PAGE_SIZE).map(item => formatEntry(item, effectivePrefixes, config)),
        items.length > PAGE_SIZE ? `\nHay ${items.length - PAGE_SIZE} resultados más. Usa una búsqueda más específica.` : '',
      ].filter(Boolean).join('\n\n'));
    }

    if (action === 'pagina' || action === 'page') {
      const page = Number.parseInt(words[2], 10);
      if (!Number.isInteger(page) || page < 1) return reply(`Uso: \`${effectivePrefix}menu pagina <número>\`.`);
      const start = (page - 1) * PAGE_SIZE;
      if (start >= items.length) return reply(`La página debe estar entre 1 y ${Math.max(1, Math.ceil(items.length / PAGE_SIZE))}.`);
      return reply(formatPage(items, effectivePrefixes, page));
    }

    if (words[1]) {
      const target = words[1].toLowerCase();
      const plugin = registry.resolve(target)
        || (typeof registry.resolveWithPrefix === 'function' ? registry.resolveWithPrefix(target, effectivePrefix) : null)
        || registry.resolve(`${config.prefixes[0]}${commandName(target)}`);
      if (!plugin) return reply(`No existe el comando "${target}". Usa \`${effectivePrefix}menu\` para consultar la lista.`);
      const item = items.find(entry => entry.plugin === plugin && entry.token.toLowerCase() === target)
        || items.find(entry => entry.plugin === plugin);
      if (!item) return reply(`El comando "${target}" está deshabilitado o no está permitido en este chat.`);
      return reply(formatEntry(item, effectivePrefixes, config));
    }

    if (!owner && isGroup && getSetting('groups') === false) {
      return reply('Los comandos están deshabilitados para este grupo.');
    }
    return reply(formatPage(items, effectivePrefixes, 1));
  }

  return {
    id: 'help',
    command: '#menu',
    aliases: ['#ayuda', '#help', '#comandos'],
    handler,
  };
}

function formatPage(items, prefixes, page) {
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const start = (page - 1) * PAGE_SIZE;
  const visible = items.slice(start, start + PAGE_SIZE);
  const groups = new Map();
  for (const item of visible) {
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
  }
  const prefix = prefixes[0];
  const lines = [
    '*SHADOW · Centro de comandos*',
    `Página ${page}/${totalPages} · ${items.length} comandos visibles`,
    `Prefijo: ${prefix}`,
    '',
    ...[...groups.entries()].flatMap(([category, entries]) => [
      `*${category.toLocaleUpperCase()}*`,
      ...entries.map(item => `• \`${prefix}${commandName(item.token)}\` — ${item.description}`),
      '',
    ]),
    `Ayuda individual: \`${prefix}menu <comando>\` · Buscar: \`${prefix}menu buscar <texto>\``,
    totalPages > 1 ? `Siguiente: \`${prefix}menu pagina ${Math.min(page + 1, totalPages)}\`` : '',
    `_Stickers de video: hasta ${stickerSeconds(false)} s para usuarios._`,
  ];
  return lines.filter(Boolean).join('\n');
}

const plugin = createMenuPlugin();
module.exports = plugin;
module.exports.createMenuPlugin = createMenuPlugin;
module.exports.commandItems = commandItems;
module.exports.formatPage = formatPage;
module.exports.HELP = HELP;
