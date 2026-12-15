'use strict';

const { integrationStore } = require('../config/integration');
const { isOwnerMessage } = require('../config/owner');
const { canUseModule } = require('../core/accessControl');
const { commandName, commandRegistry } = require('../core/commandRegistry');

function cleanJidNumber(value) {
  return String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function isConfigBotAdmin(senderId, config) {
  const number = cleanJidNumber(senderId);
  if (!number) return false;
  const configured = [
    ...(config?.botAdmins || []),
    ...String(process.env.BOT_ADMIN_NUMBERS || '').split(','),
  ].map(cleanJidNumber).filter(Boolean);
  return configured.includes(number);
}

function isConfigChatAllowed(isGroup, chatId, config) {
  const settings = config?.settings || {};
  if (!isGroup) return settings.private !== false;
  if (settings.groups === false) return false;
  const allowed = Array.isArray(settings.allowedGroups) ? settings.allowedGroups : [];
  return !allowed.length || allowed.includes(chatId);
}

function createPolicyEngine({
  db,
  store = integrationStore,
  registry = commandRegistry,
  ownerCheck = isOwnerMessage,
} = {}) {
  function findUserPermission(senderId, key) {
    if (!db) return null;
    const candidates = [
      senderId,
      key?.participantAlt,
      key?.remoteJidAlt,
      key?.senderPn,
      cleanJidNumber(senderId),
      cleanJidNumber(key?.participantAlt),
      cleanJidNumber(key?.senderPn),
    ].filter(Boolean);
    for (const id of candidates) {
      const perm = db.getUserPermission(id);
      if (perm) return perm;
      const digits = cleanJidNumber(id);
      if (digits) {
        const byBare = db.getUserPermission(digits) || db.getUserPermission(`${digits}@s.whatsapp.net`);
        if (byBare) return byBare;
      }
    }
    return null;
  }

  function findCommandPermission(cmd, chatId) {
    if (!db || !cmd) return null;
    const bare = commandName(cmd);
    const all = db.listCommandPermissions();
    const candidates = new Set([cmd.toLowerCase(), `#${bare}`, bare]);
    const scoped = all.find(item => item.scopeJid === chatId && candidates.has(item.command.toLowerCase()));
    if (scoped) return scoped;
    return all.find(item => item.scopeJid === '*' && candidates.has(item.command.toLowerCase())) || null;
  }

  function evaluateMessage({ chatId, isGroup, senderId, key, owner, cmdToken }) {
    const config = store.get();
    const actualOwner = Boolean(owner ?? ownerCheck(key, senderId));
    const groupOverride = isGroup && db ? (db.getGroupOverride(chatId)?.config || null) : null;
    const userPerm = findUserPermission(senderId, key);
    const botAdmin = isConfigBotAdmin(senderId, config) || userPerm?.role === 'bot_admin';
    const globalPrefix = config.prefixes?.[0] || '#';
    const effectivePrefix = groupOverride?.prefix || globalPrefix;

    const plugin = typeof registry.resolveWithPrefix === 'function'
      ? registry.resolveWithPrefix(cmdToken, effectivePrefix, groupOverride?.aliases || null)
      : registry.resolve(cmdToken);

    if (!plugin) {
      return { matched: false, plugin: null, effectivePrefix };
    }

    const effectiveRateLimit = groupOverride?.rateLimit ?? (config.settings?.rateLimit !== false);
    const effectiveAiProvider = groupOverride?.providers?.ai || config.providers?.ai || 'groq';
    const effectiveDownloadProvider = groupOverride?.providers?.downloads || config.providers?.downloads || 'wakafy';

    if (actualOwner) {
      return {
        matched: true,
        allowed: true,
        plugin,
        owner: true,
        botAdmin: true,
        effectivePrefix,
        effectiveRateLimit: false,
        effectiveAiProvider,
        effectiveDownloadProvider,
      };
    }

    if (plugin.ownerOnly) {
      return { matched: true, allowed: false, silent: true, reason: 'owner-only', plugin, effectivePrefix };
    }

    if (groupOverride?.blocked) {
      return { matched: true, allowed: false, silent: true, reason: 'group-blocked', plugin, effectivePrefix };
    }

    if (userPerm?.blocked) {
      return { matched: true, allowed: false, silent: true, reason: 'user-blocked', plugin, effectivePrefix };
    }

    if (!isConfigChatAllowed(isGroup, chatId, config)) {
      return { matched: true, allowed: false, silent: true, reason: 'chat-not-allowed', plugin, effectivePrefix };
    }

    if (plugin.module) {
      const userModSetting = userPerm?.permissions?.modules?.[plugin.module];
      if (userModSetting === false && !botAdmin) {
        return {
          matched: true,
          allowed: false,
          silent: false,
          replyText: `No tienes permiso para usar el módulo ${plugin.module}.`,
          reason: 'user-module-denied',
          plugin,
          effectivePrefix,
        };
      }

      const groupModOverride = groupOverride?.modules?.[plugin.module];
      let moduleAllowed;
      if (typeof groupModOverride === 'boolean') {
        moduleAllowed = groupModOverride;
      } else {
        moduleAllowed = canUseModule({ module: plugin.module, chatId, isGroup, senderId, key, owner: false }, config);
      }

      if (!moduleAllowed && !botAdmin) {
        return {
          matched: true,
          allowed: false,
          silent: false,
          replyText: `El módulo ${plugin.module} no está habilitado para este chat.`,
          reason: 'module-disabled',
          plugin,
          effectivePrefix,
        };
      }
    }

    const bareCmd = commandName(cmdToken);
    if (userPerm?.permissions?.commands?.[bareCmd] === false && !botAdmin) {
      return {
        matched: true,
        allowed: false,
        silent: false,
        replyText: `No tienes permiso para ejecutar este comando.`,
        reason: 'user-command-denied',
        plugin,
        effectivePrefix,
      };
    }

    const cmdPerm = findCommandPermission(cmdToken, chatId);
    if (cmdPerm && !botAdmin) {
      if (!cmdPerm.allowed) {
        return {
          matched: true,
          allowed: false,
          silent: false,
          replyText: `El comando está restringido en este chat.`,
          reason: 'command-denied',
          plugin,
          effectivePrefix,
        };
      }
      if (Array.isArray(cmdPerm.allowedRoles) && cmdPerm.allowedRoles.length) {
        const callerRole = userPerm?.role || 'user';
        if (!cmdPerm.allowedRoles.includes(callerRole)) {
          return {
            matched: true,
            allowed: false,
            silent: false,
            replyText: `Tu rol (${callerRole}) no tiene acceso a este comando.`,
            reason: 'command-role-denied',
            plugin,
            effectivePrefix,
          };
        }
      }
    }

    return {
      matched: true,
      allowed: true,
      plugin,
      owner: false,
      botAdmin,
      effectivePrefix,
      effectiveRateLimit,
      effectiveAiProvider,
      effectiveDownloadProvider,
    };
  }

  return {
    evaluateMessage,
    findUserPermission,
    findCommandPermission,
  };
}

module.exports = { createPolicyEngine };
