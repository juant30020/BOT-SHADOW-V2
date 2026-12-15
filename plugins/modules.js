'use strict';

const { isOwnerMessage } = require('../config/owner');
const { integrationStore } = require('../config/integration');
const { commandRegistry, commandPluginKey, commandName } = require('../core/commandRegistry');
const { getPolicyModules, getGroupRole } = require('../core/accessControl');
const { notifications } = require('../notifications/service');

const MODULES = ['downloads', 'ai', 'hd', 'groups'];
const NOTIFICATION_CATEGORIES = ['errors', 'purga', 'connection', 'security', 'activity', 'downloads'];
const PREFIX_USAGE = '`#prefijo` | `#prefijo <prefijo>`';

function isActualOwner(message) {
  const sender = message?.key?.participant || message?.key?.remoteJid || '';
  return isOwnerMessage(message?.key, sender);
}

function policyConfig(config, chatId, isGroup) {
  const policy = config.policies[chatId];
  return (policy?.modules || getPolicyModules(chatId, isGroup, config)).join(', ');
}

function createModulePlugin({
  store = integrationStore,
  registry = commandRegistry,
  authorize = isActualOwner,
  notificationCenter = notifications,
} = {}) {
  async function handler(message, sock, reply, isGroup, body) {
    if (!authorize(message)) return reply('Solo el propietario configurado puede cambiar la integración.');
    const chatId = message.key.remoteJid;
    const words = body.trim().split(/\s+/);
    const command = commandName(words[0]);
    const action = words[1]?.toLowerCase();
    const config = store.get();

    if (command === 'modulo') {
      if (!action || action === 'list') {
        return reply([
          'Módulos globales:',
          ...MODULES.map(name => `- ${name}: ${config.modules[name] ? 'on' : 'off'}`),
          ...(isGroup ? [`Módulos permitidos aquí: ${policyConfig(config, chatId, true)}`] : []),
          '',
          isGroup ? 'En grupos: `#modulo <nombre> on|off` cambia la política de este grupo.' : '`#modulo <nombre> on|off` cambia el valor global.',
        ].join('\n'));
      }
      const enabled = words[2]?.toLowerCase();
      if (!MODULES.includes(action) || !['on', 'off'].includes(enabled)) {
        return reply('Uso: `#modulo <downloads|ai|hd|groups> on|off`.');
      }
      const on = enabled === 'on';
      store.update(next => {
        if (isGroup) {
          const current = next.policies[chatId]?.modules || getPolicyModules(chatId, true, next);
          const modules = new Set(current);
          if (on) modules.add(action);
          else modules.delete(action);
          next.policies[chatId] = { ...next.policies[chatId], modules: [...modules] };
          if (on) next.modules[action] = true;
        } else {
          next.modules[action] = on;
        }
      });
      return reply(`Módulo ${action} ${enabled}${isGroup ? ` en este grupo (${chatId})` : ' globalmente'}.`);
    }

    if (command === 'alias') {
      const target = words[1];
      const alias = words[2];
      if (!target || !alias) return reply('Uso: `#alias <comando> <nuevo-alias>` o `#alias <comando> reset`.');
      const plugin = registry.findPlugin(target);
      if (!plugin) return reply(`No existe el comando "${target}".`);
      const key = commandPluginKey(plugin);
      const aliases = [...(config.aliases[key] || [])];
      if (alias.toLowerCase() === 'reset') {
        const next = { ...config, aliases: { ...config.aliases } };
        delete next.aliases[key];
        registry.assertConfig(next);
        store.save(next);
        registry.configure(next);
        return reply(`Alias personalizados de ${key} eliminados.`);
      }
      if (/\s/.test(alias) || !/^[\p{L}\p{N}][\p{L}\p{N}+_-]*$/u.test(alias)) {
        return reply('El alias debe ser un nombre sin prefijo y no contener espacios.');
      }
      if (aliases.includes(alias.toLowerCase())) return reply(`El alias ${alias} ya está configurado.`);
      const next = { ...config, aliases: { ...config.aliases, [key]: [...aliases, alias.toLowerCase()] } };
      try { registry.assertConfig(next); } catch (error) { return reply(error.message); }
      store.save(next);
      registry.configure(next);
      return reply(`Alias ${alias} agregado al comando ${key}.`);
    }

    if (command === 'prefijo') {
      if (!action || action === 'list') return reply(`Prefijo global: ${config.prefixes[0]}\n${PREFIX_USAGE}`);
      const value = action;
      if (!/^[^\p{L}\p{N}\s]{1,4}$/u.test(value)) return reply(PREFIX_USAGE);
      const next = { ...config, prefixes: [value] };
      try { registry.assertConfig(next); } catch (error) { return reply(error.message); }
      store.save(next);
      registry.configure(next);
      return reply(`Prefijo global actualizado: ${value}`);
    }

    if (command === 'grupo') {
      if (action === 'list' || !action) {
        return reply(`Grupo principal: ${config.groups.primary || 'sin vincular'}\nGrupo administrativo: ${config.groups.admin || 'sin vincular'}\nGrupo LA PURGA: ${config.groups.purga || 'sin vincular'}`);
      }
      if (action === 'link' || action === 'vincular') {
        const role = words[2]?.toLowerCase();
        if (!isGroup || !['primary', 'principal', 'admin', 'purga'].includes(role)) {
          return reply('Dentro del grupo usa `#grupo vincular principal|admin|purga`.');
        }
        const key = role === 'principal' ? 'primary' : role;
        store.update(next => { next.groups[key] = chatId; });
        if (key === 'admin') notificationCenter.setSocket(sock);
        return reply(`Grupo ${key} vinculado: ${chatId}.`);
      }
      return reply('Uso: `#grupo vincular principal|admin|purga` o `#grupo list`.');
    }

    if (command === 'notificacion') {
      const category = words[1]?.toLowerCase();
      const enabled = words[2]?.toLowerCase();
      if (!category || category === 'list') {
        return reply(NOTIFICATION_CATEGORIES
          .map(name => `${name}: ${config.notificationCategories[name] ? 'on' : 'off'}`).join('\n'));
      }
      if (!NOTIFICATION_CATEGORIES.includes(category) || !['on', 'off'].includes(enabled)) {
        return reply('Uso: `#notificacion <errors|purga|connection|security|activity|downloads> on|off`.');
      }
      store.update(next => { next.notificationCategories[category] = enabled === 'on'; });
      return reply(`Notificación ${category} ${enabled}.`);
    }

    if (command === 'proveedor') {
      const kind = words[1]?.toLowerCase();
      const provider = words[2]?.toLowerCase();
      if (!kind || kind === 'list') {
        return reply(`Proveedor de IA: ${config.providers.ai}\nProveedor de descargas: ${config.providers.downloads}\nGroq: ${process.env.GROQ_API_KEY ? 'clave configurada' : 'Falta GROQ_API_KEY'}\nUso: \`#proveedor ia groq|wakafy|openai-compatible\` o \`#proveedor descargas wakafy\`.`);
      }
      if (kind === 'ia' && provider === 'listar') {
        return reply(`Proveedor de IA seleccionado: ${config.providers.ai}\nProveedores de IA soportados: groq, wakafy, openai-compatible\nGroq API key: ${process.env.GROQ_API_KEY ? 'configurada' : 'no configurada'}\nModelo Groq: ${process.env.GROQ_MODEL || 'no configurado'}\nDisponibilidad externa: no comprobada desde WhatsApp; usa el diagnóstico en la consola.\nProveedor de descargas: ${config.providers.downloads}`);
      }
      if (kind === 'ia' && ['groq', 'wakafy', 'openai-compatible'].includes(provider)) {
        store.update(next => { next.providers.ai = provider; });
        process.env.AI_PROVIDER = provider;
        if (provider === 'groq' && !process.env.GROQ_API_KEY) {
          return reply('Proveedor de IA cambiado a Groq. Falta GROQ_API_KEY en .env; configura la clave sin modificar las variables de Wakafy. Después configura GROQ_MODEL.');
        }
        if (provider === 'groq' && !process.env.GROQ_MODEL) {
          return reply('Proveedor de IA cambiado a Groq. Falta GROQ_MODEL en .env. En la consola ejecuta `shadow.cmd models` para consultar y seleccionar un modelo activo.');
        }
        return reply(`Proveedor de IA cambiado a ${provider}.`);
      }
      if (kind === 'descargas' && provider === 'wakafy') {
        store.update(next => { next.providers.downloads = provider; });
        process.env.DOWNLOAD_PROVIDER = provider;
        return reply(`Proveedor de descargas cambiado a ${provider}.`);
      }
      return reply('Uso: `#proveedor ia groq|wakafy|openai-compatible|listar` o `#proveedor descargas wakafy`.');
    }

    if (command === 'permisos') {
      const target = isGroup ? chatId : words[1];
      if (!target) return reply('Usa `#permisos` dentro de un grupo o `#permisos <jid>` en privado.');
      return reply(`Permisos para ${target}:\nMódulos: ${policyConfig(config, target, target.endsWith('@g.us'))}\nRol: ${getGroupRole(target, config)}`);
    }

    if (command === 'adminbot') {
      const operation = words[1]?.toLowerCase();
      const number = (words[2] || '').replace(/\D/g, '');
      if (!['add', 'remove'].includes(operation) || number.length < 8 || number.length > 15) {
        return reply('Uso: `#adminbot add|remove <número>`.');
      }
      store.update(next => {
        const admins = new Set(next.botAdmins);
        if (operation === 'add') admins.add(number);
        else admins.delete(number);
        next.botAdmins = [...admins];
      });
      return reply(`Administrador autorizado ${operation === 'add' ? 'agregado' : 'eliminado'}.`);
    }

    return reply('Comando de integración no reconocido.');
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
