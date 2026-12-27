'use strict';

const { isOwnerMessage } = require('../config/owner');
const { integrationStore } = require('../config/integration');
const { commandRegistry, commandPluginKey, commandName } = require('../core/commandRegistry');
const { getPolicyModules, getGroupRole } = require('../core/accessControl');
const { notifications } = require('../notifications/service');
const { groupLabel } = require('../utils/groupCache');
const {
  dialog, moduleLabel, categoryLabel, MODULE_WORDS, CATEGORY_WORDS,
} = require('../core/dialogService');

const MODULES = ['downloads', 'ai', 'hd', 'groups'];
const NOTIFICATION_CATEGORIES = ['errors', 'purga', 'connection', 'security', 'activity', 'downloads'];
const PREFIX_USAGE = dialog.usage('Cómo cambiar el prefijo', [['#prefijo !', 'los comandos pasarán a escribirse !menu, !s…']], 'Usa de 1 a 4 símbolos, sin letras, números ni espacios.');
const AI_PROVIDERS = { groq: 'Groq', wakafy: 'Wakafy', 'openai-compatible': 'Compatible con OpenAI' };
const ROLE_LABELS = { primary: 'Grupo principal', admin: 'Grupo administrativo', purga: 'Grupo de La Purga', normal: 'Grupo normal' };

const LINK_FORMS = [['#grupo vincular principal', 'el que se modera'], ['#grupo vincular admin', 'donde llegan las denuncias'], ['#grupo vincular purga', 'el de La Purga']];

function isActualOwner(message) {
  const sender = message?.key?.participant || message?.key?.remoteJid || '';
  return isOwnerMessage(message?.key, sender);
}

function createModulePlugin({
  store = integrationStore,
  registry = commandRegistry,
  authorize = isActualOwner,
  notificationCenter = notifications,
} = {}) {
  async function handler(message, sock, reply, isGroup, body) {
    if (!authorize(message)) return reply(dialog.denied('Solo para el propietario', 'Estos ajustes los cambia el propietario del bot.'));
    const chatId = message.key.remoteJid;
    const words = body.trim().split(/\s+/);
    const command = commandName(words[0]);
    const typed = words[1]?.toLowerCase();
    const action = command === 'modulo' ? MODULE_WORDS[typed] || typed : typed;
    const config = store.get();

    if (command === 'modulo') {
      if (!action || action === 'list') {
        const here = isGroup ? config.policies[chatId]?.modules || getPolicyModules(chatId, true, config) : null;
        return reply(dialog.title('⚙️', isGroup ? 'Módulos en este grupo' : 'Módulos del bot', [
          ...MODULES.map(name => `${config.modules[name] && (!here || here.includes(name)) ? '✅' : '❌'} \`${name}\` — ${moduleLabel(name)}`),
          '',
          '› `#modulo ai on` — activa uno',
          '› `#modulo ai off` — desactiva uno',
          '› `#modulo all on` — activa todos',
          '',
          isGroup ? '_Aquí los cambios valen solo para este grupo. En privado valen para todo el bot._' : '_Aquí los cambios valen para todo el bot. Dentro de un grupo, solo para ese grupo._',
        ]));
      }
      const enabled = words[2]?.toLowerCase();
      if ((action !== 'all' && !MODULES.includes(action)) || !['on', 'off'].includes(enabled)) {
        return reply(dialog.usage('Cómo activar o desactivar módulos', [['#modulo ai on', 'activa uno'], ['#modulo ai off', 'lo desactiva'], ['#modulo', 'muestra cómo están']], `Nombres: ${MODULES.map(name => `\`${name}\` (${moduleLabel(name)})`).join(', ')} o \`all\`.`));
      }
      const on = enabled === 'on';
      store.update(next => {
        const names = action === 'all' ? MODULES : [action];
        if (isGroup) {
          const current = next.policies[chatId]?.modules || getPolicyModules(chatId, true, next);
          const modules = new Set(current);
          for (const name of names) {
            if (on) modules.add(name);
            else modules.delete(name);
            if (on) next.modules[name] = true;
          }
          next.policies[chatId] = { ...next.policies[chatId], modules: [...modules] };
        } else {
          for (const name of names) next.modules[name] = on;
        }
      });
      return reply(dialog.ok(on ? 'Módulo activado' : 'Módulo desactivado', [`› ${action === 'all' ? 'Todos los módulos' : moduleLabel(action)}`, `› Alcance: ${isGroup ? 'solo este grupo' : 'todo el bot'}`]));
    }

    if (command === 'alias') {
      const target = words[1];
      const alias = words[2];
      if (!target || !alias) return reply(dialog.usage('Cómo poner otro nombre a un comando', [['#alias play musica', '#musica funcionará igual que #play'], ['#alias play reset', 'borra los nombres añadidos']]));
      const plugin = registry.findPlugin(target);
      if (!plugin) return reply(dialog.warn('Comando no encontrado', `No existe *${target}*. Revisa los nombres con \`#menu\`.`));
      const key = registry.aliasKey ? registry.aliasKey(plugin, target) : commandPluginKey(plugin);
      const aliases = [...(config.aliases[key] || [])];
      if (alias.toLowerCase() === 'reset') {
        const next = { ...config, aliases: { ...config.aliases } };
        delete next.aliases[key];
        registry.assertConfig(next);
        store.save(next);
        registry.configure(next);
        return reply(dialog.ok('Nombres eliminados', `*${key}* vuelve a tener solo sus nombres originales.`));
      }
      if (/\s/.test(alias) || !/^[\p{L}\p{N}][\p{L}\p{N}+_-]*$/u.test(alias)) {
        return reply(dialog.warn('Ese nombre no sirve', 'Escríbelo sin el prefijo y sin espacios. Ejemplo: `#alias play musica`'));
      }
      if (aliases.includes(alias.toLowerCase())) return reply(dialog.info('Ya estaba así', `*${alias}* ya funciona para ese comando.`));
      const next = { ...config, aliases: { ...config.aliases, [key]: [...aliases, alias.toLowerCase()] } };
      try { registry.assertConfig(next); } catch (error) { return reply(dialog.warn('No se guardó el cambio', /^Conflicto/.test(error.message) ? 'Ya hay otro comando con ese nombre. Elige uno distinto.' : error.message)); }
      store.save(next);
      registry.configure(next);
      return reply(dialog.ok('Nombre añadido', `Ya puedes usar \`${config.prefixes[0]}${alias.toLowerCase()}\` igual que \`${config.prefixes[0]}${commandName(target)}\`.`));
    }

    if (command === 'prefijo') {
      if (!action || action === 'list') return reply(dialog.title('⚙️', `Prefijo actual: ${config.prefixes[0]}`, ['Es el símbolo que va delante de cada comando.', '', '› `#prefijo !` — cambiarlo por otro']));
      const value = action;
      if (!/^[^\p{L}\p{N}\s]{1,4}$/u.test(value)) return reply(PREFIX_USAGE);
      const next = { ...config, prefixes: [value] };
      try { registry.assertConfig(next); } catch (error) { return reply(dialog.warn('No se guardó el cambio', /^Conflicto/.test(error.message) ? 'Ya hay otro comando con ese nombre. Elige uno distinto.' : error.message)); }
      store.save(next);
      registry.configure(next);
      return reply(dialog.ok('Prefijo cambiado', `Desde ahora los comandos empiezan por *${value}* en todos los chats. Ejemplo: \`${value}menu\``));
    }

    if (command === 'grupo') {
      if (action === 'list' || !action) {
        const [primary, admin, purga] = await Promise.all(['primary', 'admin', 'purga'].map(key => groupLabel(config.groups[key], sock)));
        return reply(dialog.title('⚙️', 'Grupos vinculados', [
          `› Principal: ${primary}`,
          `› Administrativo: ${admin}`,
          `› La Purga: ${purga}`,
          '',
          'Para cambiar uno, escribe *dentro de ese grupo*:',
          '› `#grupo vincular principal` — el que se modera',
          '› `#grupo vincular admin` — donde llegan las denuncias y avisos',
          '› `#grupo vincular purga` — el de La Purga',
        ]));
      }
      if (action === 'link' || action === 'vincular') {
        const role = words[2]?.toLowerCase();
        if (!isGroup || !['primary', 'principal', 'admin', 'purga'].includes(role)) {
          return reply(dialog.usage('Cómo vincular un grupo', LINK_FORMS, 'Escríbelo dentro del grupo que quieras vincular.'));
        }
        const key = role === 'principal' ? 'primary' : role;
        store.update(next => {
          next.groups[key] = chatId;
          if (key === 'admin') {
            next.notificationCategories.activity = false;
            next.activityNotificationsConfigured = true;
          }
        });
        if (key === 'admin') notificationCenter.setSocket(sock);
        return reply(dialog.ok('Grupo vinculado', [`› ${await groupLabel(chatId, sock)}`, `› Ahora es: ${ROLE_LABELS[key]}`, key === 'admin' && '\nAquí llegarán las denuncias y los avisos. Consulta los controles con `#comandos-admin`.']));
      }
      return reply(dialog.usage('Cómo vincular un grupo', LINK_FORMS, 'Escríbelo dentro del grupo que quieras vincular. Con `#grupo` ves los actuales.'));
    }

    if (command === 'notificacion') {
      const category = CATEGORY_WORDS[words[1]?.toLowerCase()] || words[1]?.toLowerCase();
      const enabled = words[2]?.toLowerCase();
      if (!category || category === 'list') {
        return reply(dialog.title('⚙️', 'Avisos que envía SHADOW', [
          ...NOTIFICATION_CATEGORIES.map(name => `${config.notificationCategories[name] ? '✅' : '❌'} \`${name}\` — ${categoryLabel(name)}`),
          '',
          '› `#notificacion errors off` — desactiva uno',
          '› `#notificacion errors on` — lo activa',
          '',
          '_Los errores te llegan por privado; el resto, al grupo administrativo._',
        ]));
      }
      if (!NOTIFICATION_CATEGORIES.includes(category) || !['on', 'off'].includes(enabled)) {
        return reply(dialog.usage('Cómo cambiar los avisos', [['#notificacion errors on', 'activa uno'], ['#notificacion errors off', 'lo desactiva'], ['#notificacion', 'muestra cómo están']], `Nombres: ${NOTIFICATION_CATEGORIES.map(name => `\`${name}\` (${categoryLabel(name)})`).join(', ')}.`));
      }
      if (category === 'activity' && typeof notificationCenter.setCategory === 'function') {
        notificationCenter.setCategory(category, enabled === 'on');
      } else {
        store.update(next => {
          next.notificationCategories[category] = enabled === 'on';
          if (category === 'activity') next.activityNotificationsConfigured = true;
        });
      }
      return reply(dialog.ok(enabled === 'on' ? 'Avisos activados' : 'Avisos desactivados', `› ${categoryLabel(category)}`));
    }

    if (command === 'proveedor') {
      const kind = words[1]?.toLowerCase();
      const provider = words[2]?.toLowerCase();
      if (!kind || kind === 'list') {
        return reply(dialog.title('⚙️', 'Servicios en uso', [
          `› Inteligencia artificial: ${AI_PROVIDERS[config.providers.ai] || config.providers.ai}`,
          `› Descargas: ${AI_PROVIDERS[config.providers.downloads] || config.providers.downloads}`,
          '',
          '› `#proveedor ia listar` — ver los disponibles',
          '› `#proveedor ia groq` — cambiar el de IA',
        ]));
      }
      if (kind === 'ia' && provider === 'listar') {
        return reply(dialog.title('⚙️', 'Servicios de inteligencia artificial', [
          ...Object.entries(AI_PROVIDERS).map(([key, label]) => `${config.providers.ai === key ? '✅' : '▫️'} \`${key}\` — ${label}`),
          '',
          `› Clave de Groq: ${process.env.GROQ_API_KEY ? 'configurada' : 'sin configurar'}`,
          `› Modelo de Groq: ${process.env.GROQ_MODEL || 'sin elegir'}`,
          '',
          'Cambia con `#proveedor ia groq`. Para comprobar si responde, usa el panel: *Proveedores y modelos*.',
        ]));
      }
      if (kind === 'ia' && ['groq', 'wakafy', 'openai-compatible'].includes(provider)) {
        store.update(next => { next.providers.ai = provider; });
        process.env.AI_PROVIDER = provider;
        if (provider === 'groq' && !process.env.GROQ_API_KEY) {
          return reply(dialog.warn('Groq elegido, pero falta su clave', 'La IA no responderá con Groq hasta que añadas la clave y elijas un modelo en el panel: *Proveedores y modelos*.'));
        }
        if (provider === 'groq' && !process.env.GROQ_MODEL) {
          return reply(dialog.warn('Groq elegido, pero falta el modelo', 'Elige uno en el panel: *Proveedores y modelos*.'));
        }
        return reply(dialog.ok('Servicio de IA cambiado', `Ahora responde ${AI_PROVIDERS[provider]}.`));
      }
      if (kind === 'descargas' && provider === 'wakafy') {
        store.update(next => { next.providers.downloads = provider; });
        process.env.DOWNLOAD_PROVIDER = provider;
        return reply(dialog.ok('Servicio de descargas cambiado', `Ahora se usa ${AI_PROVIDERS[provider]}.`));
      }
      return reply(dialog.usage('Cómo elegir un servicio', [['#proveedor ia groq', 'IA con Groq'], ['#proveedor ia wakafy', 'IA con Wakafy'], ['#proveedor ia openai-compatible', 'IA con otro servicio'], ['#proveedor ia listar', 'ver los disponibles'], ['#proveedor descargas wakafy', 'descargas']]));
    }

    if (command === 'permisos') {
      const target = isGroup ? chatId : words[1];
      if (!target) return reply(dialog.usage('Cómo ver los permisos', [['#permisos']], 'Escríbelo dentro del grupo que quieras consultar. En el panel están los de todos.'));
      const permitted = config.policies[target]?.modules || getPolicyModules(target, target.endsWith('@g.us'), config);
      return reply(dialog.title('⚙️', `Permisos de ${await groupLabel(target, sock)}`, [
        ...MODULES.map(name => `${config.modules[name] && permitted.includes(name) ? '✅' : '❌'} ${moduleLabel(name)}`),
        '',
        `› Tipo: ${ROLE_LABELS[getGroupRole(target, config)] || 'Grupo normal'}`,
        '',
        'Cámbialos con `#modulo <nombre> on` o `off`.',
      ]));
    }

    if (command === 'adminbot') {
      const operation = words[1]?.toLowerCase();
      const number = (words[2] || '').replace(/\D/g, '');
      if (!['add', 'remove'].includes(operation) || number.length < 8 || number.length > 15) {
        return reply(dialog.usage('Cómo autorizar a alguien', [['#adminbot add 573001234567', 'autorizar'], ['#adminbot remove 573001234567', 'quitar la autorización']], 'Escribe el número con el código del país. Esa persona podrá ayudarte a administrar el bot, pero no cambiar tus ajustes.'));
      }
      store.update(next => {
        const admins = new Set(next.botAdmins);
        if (operation === 'add') admins.add(number);
        else admins.delete(number);
        next.botAdmins = [...admins];
      });
      return reply(dialog.ok(operation === 'add' ? 'Persona autorizada' : 'Autorización retirada', `› +${number}`));
    }

    return reply(dialog.warn('Comando no reconocido', 'Consulta los disponibles con `#menu-owner`.'));
  }

  return {
    id: 'module-management',
    command: '#modulo',
    aliases: ['#alias', '#prefijo', '#grupo', '#permisos', '#adminbot', '#notificacion', '#proveedor'],
    ownerOnly: true,
    module: 'owner-tools',
    handler,
  };
}

module.exports = createModulePlugin();
module.exports.createModulePlugin = createModulePlugin;
