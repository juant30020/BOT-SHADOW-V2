'use strict';

const { integrationStore } = require('../config/integration');
const { isOwnerMessage } = require('../config/owner');
const { canUseModule } = require('../core/accessControl');
const { canonicalCommand, commandName, commandRegistry } = require('../core/commandRegistry');
const { moduleLabel, moduleOffText } = require('../core/dialogService');
const { identity } = require('../services/identity');

function cleanJidNumber(value) {
  return String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

/** Un LID no es un teléfono: solo vale si se conoce el número que hay detrás. */
function isConfigBotAdmin(senderId, key, config) {
  const numbers = [senderId, key?.participantAlt, key?.remoteJidAlt, key?.senderPn].filter(Boolean)
    .map(id => (String(id).endsWith('@lid') ? identity.phoneOf(id) : cleanJidNumber(id))).filter(Boolean);
  if (!numbers.length) return false;
  const configured = [
    ...(config?.botAdmins || []),
    ...String(process.env.BOT_ADMIN_NUMBERS || '').split(','),
  ].map(cleanJidNumber).filter(Boolean);
  return numbers.some(number => configured.includes(number));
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
    ].filter(Boolean).flatMap(id => identity.idsOf(id));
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

  const canonicalOf = (plugin, cmd) => (typeof registry.canonical === 'function' ? registry.canonical(plugin, cmd) : canonicalCommand(plugin, cmd));

  function findCommandPermission(cmd, chatId, plugin) {
    if (!db || !cmd) return null;
    const bare = commandName(cmd);
    const all = db.listCommandPermissions();
    const main = canonicalOf(plugin, cmd);
    const candidates = new Set([cmd.toLowerCase(), `#${bare}`, bare, main, `#${main}`]);
    // Entre el alias y el comando principal manda la regla más estricta; la del chat, sobre la general.
    for (const scope of [chatId, '*']) {
      const rules = all.filter(item => item.scopeJid === scope && candidates.has(item.command.toLowerCase()));
      if (rules.length) return rules.find(item => !item.allowed) || rules.find(item => item.allowedRoles?.length) || rules[0];
    }
    return null;
  }

  function evaluateMessage({ chatId, isGroup, senderId, key, owner, cmdToken }) {
    const config = store.get();
    const actualOwner = Boolean(owner ?? ownerCheck(key, senderId));
    const groupOverride = isGroup && db ? (db.getGroupOverride(chatId)?.config || null) : null;
    const userPerm = findUserPermission(senderId, key);
    const botAdmin = isConfigBotAdmin(senderId, key, config) || userPerm?.role === 'bot_admin';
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

    const groupPolicyModules = isGroup && Array.isArray(config.policies?.[chatId]?.modules)
      ? config.policies[chatId].modules
      : null;
    const moduleDisabled = plugin.module && (
      config.modules[plugin.module] === false
      || groupOverride?.modules?.[plugin.module] === false
      || (groupPolicyModules && !groupPolicyModules.includes(plugin.module))
    );

    if (moduleDisabled && !actualOwner) {
      return {
        matched: true,
        allowed: false,
        silent: false,
        replyText: moduleOffText(plugin.module),
        reason: 'module-disabled',
        plugin,
        effectivePrefix,
      };
    }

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
          replyText: `El propietario del bot te quitó el acceso a *${moduleLabel(plugin.module)}*.`,
          reason: 'user-module-denied',
          plugin,
          effectivePrefix,
        };
      }

      const groupModOverride = groupOverride?.modules?.[plugin.module];
      const explicitlyDisabled = config.modules[plugin.module] === false
        || groupModOverride === false
        || (groupPolicyModules && !groupPolicyModules.includes(plugin.module));
      let moduleAllowed;
      if (typeof groupModOverride === 'boolean') {
        moduleAllowed = groupModOverride;
      } else {
        moduleAllowed = canUseModule({ module: plugin.module, chatId, isGroup, senderId, key, owner: false }, config);
      }

      if (!moduleAllowed && (!botAdmin || explicitlyDisabled)) {
        return {
          matched: true,
          allowed: false,
          silent: false,
          replyText: moduleOffText(plugin.module),
          reason: 'module-disabled',
          plugin,
          effectivePrefix,
        };
      }
    }

    const bareCmd = commandName(cmdToken);
    const commandRules = userPerm?.permissions?.commands;
    if ((commandRules?.[bareCmd] === false || commandRules?.[canonicalOf(plugin, cmdToken)] === false) && !botAdmin) {
      return {
        matched: true,
        allowed: false,
        silent: false,
        replyText: 'El propietario del bot te quitó el acceso a este comando.',
        reason: 'user-command-denied',
        plugin,
        effectivePrefix,
      };
    }

    const cmdPerm = findCommandPermission(cmdToken, chatId, plugin);
    if (cmdPerm && !botAdmin) {
      if (!cmdPerm.allowed) {
        return {
          matched: true,
          allowed: false,
          silent: false,
          replyText: 'Este comando está desactivado en este chat.',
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
            replyText: 'Este comando está reservado a personas autorizadas por el propietario del bot.',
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
