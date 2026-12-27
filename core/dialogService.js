'use strict';

/*
 * Un solo estilo para todo lo que dice SHADOW:
 *   *icono Título*      qué pasó, en pocas palabras
 *   cuerpo              por qué, o qué hacer ahora
 *   › `#comando` — …    pasos o datos
 * El icono decide también la reacción: ❌ ⚠️ 🔒 ✏️ significan que no se hizo lo pedido.
 */
const FAILURE_ICONS = ['❌', '⚠️', '🔒', '✏️'];

function compose(icon, heading, body = []) {
  const lines = (Array.isArray(body) ? body : [body]).filter(line => line !== null && line !== undefined && line !== false);
  const title = `*${icon} ${heading}*`;
  return lines.length ? `${title}\n\n${lines.join('\n')}` : title;
}

const dialog = {
  ok: (heading, body) => compose('✅', heading, body),
  info: (heading, body) => compose('ⓘ', heading, body),
  error: (heading, body) => compose('❌', heading, body),
  warn: (heading, body) => compose('⚠️', heading, body),
  denied: (heading, body) => compose('🔒', heading, body),
  title: compose,
  /** Cómo se escribe un comando: `forms` es una lista de [comando, qué hace]. */
  usage(heading, forms, note) {
    const lines = forms.map(([command, detail]) => (detail ? `› \`${command}\` — ${detail}` : `› \`${command}\``));
    return compose('✏️', heading, note ? [...lines, '', note] : lines);
  },
};

const PLAIN_FAILURE = /^(uso\b|error\b|no se pudo\b|no puedes\b|no tienes\b|solo\b|falta\b|inv[aá]lid[oa]\b|no hay\b|no existe\b|no encontrado\b|no se encontr[oó]\b|fall[oó]\b|el bot necesita\b|el propietario est[aá] protegido\b|la herramienta .* est[aá] desactivada\b|el m[oó]dulo .* no est[aá] habilitado\b|el comando .* restringido\b|tu rol .* no tiene\b|bloquead[oa]\b|deshabilitad[oa]\b|no permitido\b|no autorizado\b|no soportad[oa]\b|no disponible\b|se omitieron\b)/i;
const titleIcon = value => String(value || '').trimStart().match(/^\*(✅|ⓘ|❌|⚠️|🔒|✏️|⏳|🕐|⚙️|🔐)\s/u)?.[1];
const hasDialogTitle = value => !!titleIcon(value);

/** ¿La respuesta dice que no se hizo lo pedido? Lo decide el icono; sin él, cómo empieza el texto. */
function isFailureReply(value, { titledOnly = false } = {}) {
  const icon = titleIcon(value);
  if (icon) return FAILURE_ICONS.includes(icon);
  if (titledOnly) return false;
  if (/^\s*\[ (?:FALLA|BLOQUEO DE SEGURIDAD)/u.test(String(value || ''))) return true;
  return PLAIN_FAILURE.test(String(value || '').replace(/[\\*_`]/g, '').replace(/^[^\p{L}\p{N}]+/u, '').trim().toLocaleLowerCase('es'));
}

const MODULE_LABELS = {
  downloads: 'Descargas',
  ai: 'Inteligencia artificial',
  hd: 'Mejora de imágenes',
  groups: 'Herramientas de grupo',
  utilities: 'Juego social',
  purga: 'La Purga',
  admin: 'Grupo administrativo',
};
const MODULE_WORDS = { descargas: 'downloads', ia: 'ai', imagen: 'hd', imagenes: 'hd', 'imágenes': 'hd', grupos: 'groups', grupo: 'groups', todos: 'all', todo: 'all' };

const CATEGORY_LABELS = {
  errors: 'Errores',
  purga: 'La Purga',
  connection: 'Conexión',
  security: 'Seguridad',
  activity: 'Actividad',
  downloads: 'Descargas',
};
const CATEGORY_WORDS = { errores: 'errors', conexion: 'connection', 'conexión': 'connection', seguridad: 'security', actividad: 'activity', descargas: 'downloads' };

const FEATURE_LABELS = {
  welcome: 'Bienvenida',
  goodbye: 'Despedida',
  antilink: 'Borrar enlaces',
  antidelete: 'Mostrar mensajes borrados',
  hidetag: 'Avisar a todos',
  kick: 'Expulsar',
  add: 'Añadir personas',
  promote: 'Nombrar administradores',
  demote: 'Quitar administradores',
};

const moduleLabel = name => MODULE_LABELS[name] || String(name || 'este módulo');
const categoryLabel = name => CATEGORY_LABELS[name] || String(name || '');
const featureLabel = name => FEATURE_LABELS[name] || String(name || '');
const onOff = value => (value ? 'activado ✅' : 'desactivado ❌');

/** Módulo apagado: el mismo texto lo diga el panel, la política o el propio comando. */
const moduleOffText = name => dialog.denied('Función desactivada', `*${moduleLabel(name)}* está desactivado en este chat. Solo el propietario del bot puede activarlo.`);

function createDialogService() {
  function render(type, detail, options = {}) {
    const text = String(detail ?? '').trim();
    if (options.personality === 'purga' && !/^[[*]/.test(text)) return text ? `[ LA PURGA ]\n\n${text}` : '[ LA PURGA ]';
    if (type === 'permission' && !hasDialogTitle(text)) return dialog.denied('Sin permiso', text);
    return text;
  }
  return { render };
}

const dialogService = createDialogService();

module.exports = {
  createDialogService, dialogService, dialog, isFailureReply, hasDialogTitle,
  moduleLabel, categoryLabel, featureLabel, onOff, moduleOffText,
  MODULE_LABELS, MODULE_WORDS, CATEGORY_LABELS, CATEGORY_WORDS, FEATURE_LABELS,
};
