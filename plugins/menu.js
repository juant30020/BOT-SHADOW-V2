'use strict';

const fs = require('fs');
const path = require('path');

const { integrationStore } = require('../config/integration');
const { getPolicyModules } = require('../core/accessControl');
const { commandName, commandRegistry } = require('../core/commandRegistry');
const { stickerSeconds } = require('../config/settings');
const { dialog, moduleLabel } = require('../core/dialogService');

const PAGE_SIZE = 12;
const VERSION_FILE = path.join(__dirname, '..', 'VERSION.md');

function readVersionNote() {
  try {
    return fs.readFileSync(VERSION_FILE, 'utf8').trim();
  } catch {
    return dialog.error('No pude leer las novedades', 'Falta el archivo VERSION.md en la carpeta del bot.');
  }
}

// Temas del menú, en el orden en que se muestran. `words` son las formas de pedirlos: #menu descargas.
const CATEGORIES = {
  multimedia: { label: '🎨 Stickers y video', words: ['stickers', 'multimedia', 'video', 'videos'] },
  descargas: { label: '⬇️ Descargas', words: ['descargas', 'descarga'] },
  'inteligencia artificial': { label: '🤖 Inteligencia artificial', words: ['ia', 'inteligencia'] },
  'juego social': { label: '💞 Juego de parejas', words: ['juegos', 'parejas', 'social'] },
  moderación: { label: '🛡️ Moderación', words: ['moderacion', 'moderación'] },
  grupo: { label: '👥 Herramientas de grupo', words: ['grupo', 'grupos'] },
  administración: { label: '🧰 Grupo administrativo', words: ['administracion', 'administración'] },
  propietario: { label: '👑 Propietario', words: ['propietario', 'owner'] },
  'la purga': { label: '🌑 La Purga', words: ['lapurga'] },
  ayuda: { label: 'ℹ️ Ayuda', words: ['ayudas'] },
};
const CATEGORY_ORDER = Object.keys(CATEGORIES);
const categoryText = category => CATEGORIES[category]?.label || category.charAt(0).toLocaleUpperCase('es') + category.slice(1);

// [tema, qué hace, cómo se escribe, ejemplo]
const HELP = {
  s: ['multimedia', 'Crea un sticker con una imagen, un video o un enlace. Puedes añadirle una frase.', '#s [frase o enlace]', '#s hola'],
  's+a': ['multimedia', 'Crea un sticker de video con sonido.', '#s+a [enlace]', '#s+a'],
  toimg: ['multimedia', 'Convierte un sticker en imagen.', '#toimg (respondiendo a un sticker)'],
  tomp4: ['multimedia', 'Convierte un sticker animado en video.', '#tomp4 (respondiendo a un sticker)'],
  's-name': ['multimedia', 'Le pone tu nombre a un sticker.', '#s-name "paquete" "autor"', '#s-name "Mis stickers" "Juan"'],
  recortar: ['multimedia', 'Hace cuadrado un video: recorta los lados o añade barras o fondo difuminado.', '#recortar [barras|blur]', '#recortar blur'],
  hd: ['multimedia', 'Duplica la resolución de una imagen.', '#hd (con una imagen o respondiendo a una)'],
  menu: ['ayuda', 'Muestra los comandos y explica cada uno.', '#menu [tema o comando]', '#menu descargas'],
  version: ['ayuda', 'Muestra la versión y sus novedades.', '#version'],
  shadow: ['propietario', 'Muestra el estado del bot, analiza un grupo o reinicia.', '#shadow [estado|scan|reiniciar]', '#shadow estado'],
  purga: ['la purga', 'Dirige las rondas de La Purga. Escrito solo, inicia una ronda.', '#purga [ayuda|estado|reporte|...]', '#purga ayuda'],
  ai: ['inteligencia artificial', 'Responde preguntas y recuerda la conversación.', '#ai <pregunta>', '#ai ¿qué puedo cocinar con arroz?'],
  play: ['descargas', 'Busca una canción y te envía el audio.', '#play <canción>', '#play Bohemian Rhapsody'],
  ytmp3: ['descargas', 'Envía el audio de un video de YouTube.', '#ytmp3 <enlace o nombre>', '#ytmp3 Bohemian Rhapsody'],
  ytmp4: ['descargas', 'Envía un video de YouTube.', '#ytmp4 <enlace o nombre>', '#ytmp4 tráiler Dune'],
  spotify: ['descargas', 'Envía el audio de una canción o un álbum de Spotify.', '#spotify <enlace>'],
  soundcloud: ['descargas', 'Envía el audio de una canción de SoundCloud.', '#soundcloud <enlace>'],
  tiktok: ['descargas', 'Envía un video de TikTok.', '#tiktok <enlace>'],
  instagram: ['descargas', 'Envía las fotos o videos de una publicación de Instagram.', '#instagram <enlace>'],
  facebook: ['descargas', 'Envía un video de Facebook.', '#facebook <enlace>'],
  pinterest: ['descargas', 'Envía la imagen o el video de un pin.', '#pinterest <enlace>'],
  twitter: ['descargas', 'Envía las fotos o videos de una publicación de X (Twitter).', '#twitter <enlace>'],
  antilink: ['grupo', 'Borra los enlaces que envíen quienes no son administradores.', '#antilink on|off', '#antilink on'],
  welcome: ['grupo', 'Saluda a quien entra al grupo. Puedes cambiar el mensaje.', '#welcome on|off|texto <mensaje>', '#welcome texto Hola {participant}'],
  goodbye: ['grupo', 'Se despide de quien sale del grupo. Puedes cambiar el mensaje.', '#goodbye on|off|texto <mensaje>', '#goodbye on'],
  herramienta: ['grupo', 'Muestra las herramientas del grupo y las activa o desactiva.', '#herramienta <nombre> on|off', '#herramienta kick on'],
  herramientas: ['grupo', 'Activa o desactiva todas las herramientas del grupo a la vez.', '#herramientas all on|off', '#herramientas all on'],
  hidetag: ['grupo', 'Envía un mensaje que notifica a todo el grupo.', '#hidetag <mensaje>', '#hidetag Reunión a las 8'],
  kick: ['grupo', 'Expulsa a una o varias personas.', '#kick @persona'],
  add: ['grupo', 'Añade a alguien por su número, con el código del país.', '#add <número>', '#add 573001234567'],
  promote: ['grupo', 'Nombra administrador a alguien.', '#promote @persona'],
  demote: ['grupo', 'Quita la administración a alguien.', '#demote @persona'],
  silence: ['moderación', 'Borra todo lo que escriba una persona durante un tiempo.', '#silence @persona <tiempo> <motivo>', '#silence @persona 30m spam'],
  dessilence: ['moderación', 'Quita el silencio a una persona.', '#dessilence @persona'],
  ban: ['moderación', 'Impide a una persona usar ciertos comandos, o todos. Podrá seguir escribiendo.', '#ban @persona <comandos|all>', '#ban @persona play, ytmp3'],
  deban: ['moderación', 'Le devuelve los comandos a una persona.', '#deban @persona <comandos|all>', '#deban @persona all'],
  denuncia: ['moderación', 'Avisa de una persona a quien administra el bot. Con tres denuncias se la silencia.', '#denuncia @persona <motivo>', '#denuncia @persona insulta en el grupo'],
  advertencia: ['moderación', 'Publica una advertencia a una persona y la guarda en su historial.', '#advertencia @persona <motivo> [| <mensaje>]', '#advertencia @persona spam'],
  admin: ['administración', 'Revisa denuncias y modera el grupo principal desde el grupo administrativo.', '#admin [estado|denuncias|resolver|silencio|dessilence|ban|deban]', '#admin denuncias'],
  'comandos-admin': ['administración', 'Muestra todos los controles del grupo administrativo.', '#comandos-admin'],
  ticket: ['administración', 'Da el código de una denuncia para copiarlo.', '#ticket (respondiendo al aviso)'],
  modulo: ['propietario', 'Muestra las funciones del bot y las activa o desactiva.', '#modulo <nombre|all> on|off', '#modulo ai on'],
  alias: ['propietario', 'Añade otro nombre a un comando.', '#alias <comando> <nombre|reset>', '#alias play musica'],
  prefijo: ['propietario', 'Cambia el símbolo que va delante de los comandos.', '#prefijo <símbolo>', '#prefijo !'],
  grupo: ['propietario', 'Elige qué grupo es el principal, el administrativo y el de La Purga.', '#grupo vincular principal|admin|purga', '#grupo vincular admin'],
  permisos: ['propietario', 'Muestra qué funciones tiene permitidas este grupo.', '#permisos'],
  adminbot: ['propietario', 'Autoriza a alguien a ayudar a administrar el bot, o le quita la autorización.', '#adminbot add|remove <número>', '#adminbot add 573001234567'],
  notificacion: ['propietario', 'Elige qué avisos envía el bot.', '#notificacion <nombre> on|off', '#notificacion errors on'],
  proveedor: ['propietario', 'Elige el servicio que usa la IA.', '#proveedor ia <nombre|listar>', '#proveedor ia listar'],
  grupos: ['propietario', 'Permite o impide usar el bot en los grupos.', '#grupos on|off', '#grupos on'],
  privado: ['propietario', 'Permite o impide usar el bot por privado.', '#privado on|off', '#privado off'],
  limite: ['propietario', 'Activa o desactiva la espera entre comandos.', '#limite on|off', '#limite on'],
  listagrupos: ['propietario', 'Muestra los grupos del bot con su número.', '#listagrupos'],
  permitir: ['propietario', 'Permite el bot en un grupo de la lista.', '#permitir [número de la lista]', '#permitir 2'],
  quitar: ['propietario', 'Quita un grupo de los permitidos.', '#quitar [número de la lista]', '#quitar 2'],
  paquete: ['propietario', 'Cambia el nombre y el autor de los stickers nuevos.', '#paquete "nombre" "autor"', '#paquete "Mis stickers" "Juan"'],
  duracion: ['propietario', 'Cambia cuánto pueden durar los stickers de video.', '#duracion [segundos|todos on|todos off]', '#duracion 15'],
  'menu-owner': ['propietario', 'Muestra solo los comandos del propietario.', '#menu-owner'],
  revincular: ['propietario', 'Vuelve a vincular WhatsApp con un código QR nuevo.', '#revincular'],
  ship: ['juego social', 'Mide la compatibilidad entre dos personas.', '#ship @persona1 @persona2'],
  formarpareja: ['juego social', 'Le pide a alguien ser tu pareja en el juego.', '#formarpareja @persona'],
  kiss: ['juego social', 'Le da un beso a tu pareja del juego.', '#kiss @persona'],
  divorcio: ['juego social', 'Termina tu pareja del juego.', '#divorcio @persona'],
  forzarpareja: ['propietario', 'Une a dos personas en el juego sin preguntarles.', '#forzarpareja @persona1 @persona2'],
  forzardivorcio: ['propietario', 'Separa a una pareja del juego.', '#forzardivorcio @persona1 @persona2'],
};
// Otros nombres del mismo comando: misma explicación, con su propio nombre en el uso.
const OTHER_NAMES = {
  s: ['sticker', 'stiker'], toimg: ['stickertoimg', 's2img'], tomp4: ['stickertovideo', 's2mp4'], recortar: ['1:1', '1x1', 'square'],
  hd: ['mejorar'], menu: ['ayuda', 'help', 'comandos'], version: ['verision'], ai: ['ia'], deban: ['unban'], duracion: ['duración'],
};
for (const [main, names] of Object.entries(OTHER_NAMES)) {
  for (const name of names) {
    const [category, description, usage, example] = HELP[main];
    const rename = text => text?.replace(`#${main}`, () => `#${name}`);
    HELP[name] = [category, description, rename(usage), rename(example)];
  }
}

function canonicalMetadata(token, plugin) {
  return HELP[commandName(token)] || HELP[commandName(plugin.command)] || [
    plugin.module || 'utilidades',
    'Este comando todavía no tiene explicación.',
    token,
  ];
}

const categoryRank = category => (CATEGORY_ORDER.includes(category) ? CATEGORY_ORDER.indexOf(category) : CATEGORY_ORDER.length);

/** Cada comando una vez: sus otros nombres se ven en su ayuda. #s+a cuenta aparte de #s porque hace otra cosa. */
function mainItems(items, registry) {
  return items.filter(item => {
    const name = commandName(item.token);
    const main = registry.canonical(item.plugin, item.token);
    return name === main || (HELP[name] && HELP[main] && HELP[name][1] !== HELP[main][1]);
  });
}

function commandItems(registry, { owner, chatId, isGroup, config }) {
  const allowed = new Set(getPolicyModules(chatId, isGroup, config));
  const items = [];
  for (const plugin of registry.plugins) {
    if (plugin.id === 'shadow') continue;
    if (plugin.ownerOnly && !owner) continue;
    if (!owner && plugin.module && (config.modules[plugin.module] === false || !allowed.has(plugin.module))) continue;
    const tokens = new Set([
      plugin.command,
      ...(plugin.aliases || []),
      ...registry.customAliases(plugin, config),
    ]);
    for (const token of tokens) {
      if (registry.resolve(token) !== plugin && registry.resolve(`${config.prefixes[0]}${commandName(token)}`) !== plugin) continue;
      const [category, description, usage, example] = canonicalMetadata(HELP[commandName(token)] ? token : registry.canonical(plugin, token), plugin);
      // Algunos comandos del propietario viven en un archivo que también usan los demás.
      if (category === 'propietario' && !owner) continue;
      items.push({
        token,
        example,
        category,
        description,
        usage,
        plugin,
      });
    }
  }
  return items.sort((a, b) => categoryRank(a.category) - categoryRank(b.category) || a.category.localeCompare(b.category, 'es') || a.token.localeCompare(b.token, 'es'));
}

function formatEntry(item, prefixes, config, registry) {
  const main = registry.canonical(item.plugin, item.token);
  const aliases = [...new Set([
    item.plugin.command,
    ...(item.plugin.aliases || []),
    ...registry.customAliases(item.plugin, config),
  ])].filter(alias => commandName(alias) !== commandName(item.token) && registry.canonical(item.plugin, alias) === main);
  const access = item.plugin.ownerOnly || item.category === 'propietario'
    ? 'el propietario del bot'
    : commandName(item.token) === 'denuncia'
      ? 'cualquier persona del grupo'
      : item.plugin.module === 'groups'
        ? 'administradores del grupo'
        : item.plugin.module === 'admin'
          ? 'administradores del grupo administrativo'
          : item.plugin.module
            ? `todos, si *${moduleLabel(item.plugin.module)}* está activo en el chat`
            : 'todos';
  const prefix = prefixes[0];
  const name = commandName(item.token);
  return [
    `*${prefix}${name}*`,
    item.description,
    '',
    `› Uso: \`${withPrefix(item.usage, prefix)}\``,
    item.example && item.example !== item.usage ? `› Ejemplo: \`${withPrefix(item.example, prefix)}\`` : null,
    `› Quién: ${access}`,
    ['kick', 'add', 'promote', 'demote', 'silence', 'antilink'].includes(name) ? '› Necesita que SHADOW sea administrador del grupo' : null,
    aliases.length ? `› También: ${aliases.map(alias => `\`${prefix}${commandName(alias)}\``).join(', ')}` : null,
  ].filter(line => line !== null).join('\n');
}

function createMenuPlugin({ registry = commandRegistry, store = integrationStore } = {}) {
  async function handler(message, _sock, reply, isGroup, body, owner = false) {
    const chatId = message?.key?.remoteJid || '';
    const config = store.get();
    const settings = config.settings || {};
    const allowed = isGroup
      ? settings.groups !== false && (!settings.allowedGroups?.length || settings.allowedGroups.includes(chatId))
      : settings.private !== false;
    if (!owner && !allowed) {
      return reply(dialog.denied('Bot desactivado aquí', 'El propietario no ha activado los comandos en este chat.'));
    }
    const prefix = message?.effectivePrefix || config.prefixes[0];
    const words = body.trim().split(/\s+/);
    const requestedCommand = commandName(words[0] || '');
    if (requestedCommand === 'version' || requestedCommand === 'verision') {
      return reply(readVersionNote());
    }
    const action = commandName(words[1] || '');
    const items = commandItems(registry, { owner, chatId, isGroup, config });
    const main = mainItems(items, registry);
    if (action === 'buscar' || action === 'search') {
      const query = words.slice(2).join(' ').trim();
      if (!query) return reply(dialog.usage('Buscar un comando', [[`${prefix}menu buscar sticker`]]));
      const needle = query.toLocaleLowerCase('es');
      const matches = item => `${item.token} ${item.description} ${item.category} ${item.usage}`.toLocaleLowerCase('es').includes(needle);
      // Si solo coincide otro nombre (#ia), se muestra el comando al que pertenece.
      const found = main.filter(item => matches(item) || items.some(other => other.plugin === item.plugin
        && registry.canonical(other.plugin, other.token) === commandName(item.token) && matches(other)));
      if (!found.length) return reply(dialog.warn('Sin resultados', `No encontré comandos que coincidan con "${query}". Mira la lista con \`${prefix}menu\`.`));
      const extra = found.length - PAGE_SIZE;
      return reply([
        `*🔎 Resultados para "${query}": ${found.length}*`,
        ...found.slice(0, PAGE_SIZE).map(item => shortEntry(item, prefix)),
        extra > 0 ? `_Y ${extra} más. Escribe algo más concreto para verlos._` : `Para ver cómo se usa uno: \`${prefix}menu ${commandName(found[0].token)}\``,
      ].join('\n\n'));
    }

    if (action === 'pagina' || action === 'page') {
      const page = Number.parseInt(words[2], 10);
      if (!Number.isInteger(page) || page < 1) return reply(dialog.warn('Falta el número de página', `Uso: \`${prefix}menu pagina 2\``));
      const total = Math.max(1, Math.ceil(main.length / PAGE_SIZE));
      if (page > total) return reply(dialog.warn('Esa página no existe', `La página debe estar entre 1 y ${total}.`));
      return reply(formatPage(main, prefix, page));
    }

    if (words[1]) {
      const target = words[1].toLowerCase();
      // Sin prefijo, "descargas" o "ia" son temas; con él, #ia es el comando.
      const category = /^[\p{L}\p{N}]/u.test(target) ? CATEGORY_ORDER.find(key => CATEGORIES[key].words.includes(target)) : null;
      const inCategory = category ? main.filter(item => item.category === category) : [];
      if (inCategory.length > 1) return reply(formatCategory(category, inCategory, prefix));
      const plugin = registry.resolve(target)
        || (typeof registry.resolveWithPrefix === 'function' ? registry.resolveWithPrefix(target, prefix) : null)
        || registry.resolve(`${config.prefixes[0]}${commandName(target)}`);
      const hidden = plugin && ((plugin.ownerOnly && !owner) || plugin.id === 'shadow');
      if (category && (!plugin || hidden) && category !== 'propietario') {
        return reply(dialog.denied(`${categoryText(category)}: no disponible aquí`, 'Ninguno de esos comandos está activo para ti en este chat.'));
      }
      if (!plugin || hidden) return reply(dialog.warn('Comando no encontrado', `No existe *${target}*. Mira la lista con \`${prefix}menu\`.`));
      const name = commandName(target);
      const item = items.find(entry => entry.plugin === plugin && commandName(entry.token) === name)
        || items.find(entry => entry.plugin === plugin && commandName(entry.token) === registry.canonical(plugin, target));
      if (!item) return reply(dialog.denied('No disponible aquí', `*${prefix}${name}* existe, pero no está activo en este chat.`));
      return reply(formatEntry(item, [prefix], config, registry));
    }

    return reply(formatMenu(main, prefix));
  }

  return {
    id: 'help',
    command: '#menu',
    aliases: ['#ayuda', '#help', '#comandos', '#version', '#verision'],
    handler,
  };
}

const withPrefix = (text, prefix) => prefix + text.replace(/^[.#\/]+/u, '');
const useText = (item, prefix) => withPrefix(item.usage, prefix);
const shortEntry = (item, prefix) => `\`${useText(item, prefix)}\`\n${item.description}`;

function byCategory(items) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
  }
  return groups;
}

/** Vista general: todos los comandos por tema en un solo mensaje. */
function formatMenu(items, prefix) {
  const groups = byCategory(items);
  const sample = groups.has('descargas') ? ['descargas', 'play'] : ['stickers', 's'];
  return [
    '*🌑 SHADOW · Centro de comandos*',
    items.length === 1 ? '1 comando disponible para ti' : `${items.length} comandos disponibles para ti`,
    '',
    ...[...groups].flatMap(([category, entries]) => [
      `*${categoryText(category)}*`,
      entries.map(item => `\`${prefix}${commandName(item.token)}\``).join('  '),
      '',
    ]),
    '*¿Qué hace cada uno?*',
    `› \`${prefix}menu ${sample[0]}\` — explica los de ese tema`,
    `› \`${prefix}menu ${sample[1]}\` — explica ese comando`,
    `› \`${prefix}menu buscar sticker\` — busca por palabra`,
  ].join('\n');
}

function formatCategory(category, items, prefix) {
  return [
    `*${categoryText(category)}*`,
    ...items.map(item => shortEntry(item, prefix)),
    ...(category === 'multimedia' ? [`_Los stickers de video duran hasta ${stickerSeconds(false)} segundos._`] : []),
    `Más detalles de uno: \`${prefix}menu ${prefix}${commandName(items[0].token)}\``,
  ].join('\n\n');
}

function formatPage(items, prefix, page) {
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const start = (page - 1) * PAGE_SIZE;
  return [
    `*🌑 SHADOW · Página ${page}/${totalPages}*`,
    ...[...byCategory(items.slice(start, start + PAGE_SIZE))].flatMap(([category, entries]) => [
      `*${categoryText(category)}*`,
      ...entries.map(item => shortEntry(item, prefix)),
    ]),
    ...(page < totalPages ? [`Siguiente: \`${prefix}menu pagina ${page + 1}\``] : []),
  ].join('\n\n');
}

const plugin = createMenuPlugin();
module.exports = plugin;
module.exports.createMenuPlugin = createMenuPlugin;
module.exports.commandItems = commandItems;
module.exports.formatPage = formatPage;
module.exports.HELP = HELP;
