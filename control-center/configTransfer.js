'use strict';

const fs = require('fs');
const path = require('path');
const {
  HttpInputError,
  sanitizeObject,
  validateGroupJid,
  validateGroupOverridePatch,
  validatePort,
} = require('./security');

const DEFAULT_BACKUP_DIR = path.join(require('../config/paths').BACKUPS_DIR, 'config-imports');

function exportConfig({ db, store }) {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    integration: store.get(),
    panelSettings: db.getAllSettings(),
    groupOverrides: db.listGroupOverrides(),
    userPermissions: db.listUserPermissions(),
    commandPermissions: db.listCommandPermissions(),
  };
}

function validatePanelSettingsPatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpInputError('panelSettings inválido.');
  }
  const clean = {};
  if (raw.port !== undefined) {
    if (!validatePort(raw.port)) throw new HttpInputError('Puerto de panel inválido en importación.');
    clean.port = Number(raw.port);
  }
  if (raw.lanEnabled !== undefined) {
    if (typeof raw.lanEnabled !== 'boolean') throw new HttpInputError('lanEnabled debe ser booleano.');
    clean.lanEnabled = raw.lanEnabled;
    clean.host = raw.lanEnabled ? '0.0.0.0' : '127.0.0.1';
  }
  for (const key of ['errorRetentionDays', 'perfRetentionDays', 'downloadRetentionDays']) {
    if (raw[key] !== undefined) {
      const val = Number(raw[key]);
      if (!Number.isInteger(val) || val < 1 || val > 365) throw new HttpInputError(`${key} inválido en importación.`);
      clean[key] = val;
    }
  }
  if (raw.tempMaxAgeHours !== undefined) {
    const val = Number(raw.tempMaxAgeHours);
    if (!Number.isFinite(val) || val < 0.5 || val > 72) throw new HttpInputError('tempMaxAgeHours inválido.');
    clean.tempMaxAgeHours = val;
  }
  if (typeof raw.language === 'string' && raw.language.trim()) clean.language = raw.language.trim().slice(0, 12);
  if (typeof raw.timezone === 'string' && raw.timezone.trim()) clean.timezone = raw.timezone.trim().slice(0, 64);
  return clean;
}

function importConfig({
  bundle,
  db,
  store,
  registry,
  backupDir = DEFAULT_BACKUP_DIR,
  lanAllowed = false,
} = {}) {
  const safeBundle = sanitizeObject(bundle);
  if (!safeBundle || typeof safeBundle !== 'object' || Array.isArray(safeBundle) || safeBundle.version !== 1) {
    throw new HttpInputError('El archivo de configuración debe tener formato JSON válido con version: 1.');
  }

  const previousIntegration = store.get();
  const previousSnapshot = exportConfig({ db, store });

  let nextIntegration = previousIntegration;
  if (safeBundle.integration !== undefined) {
    const candidate = {
      ...safeBundle.integration,
      identity: {
        ...(safeBundle.integration.identity || {}),
        // Proteger el propietario activo para evitar secuestro o conflicto accidental al importar.
        ownerNumber: previousIntegration.identity?.ownerNumber ?? safeBundle.integration?.identity?.ownerNumber ?? null,
      },
    };
    try {
      nextIntegration = store.validate(candidate);
      registry.assertConfig(nextIntegration);
    } catch (error) {
      throw new HttpInputError(`Configuración de integración inválida: ${error.message}`);
    }
  }

  const nextPanelPatch = safeBundle.panelSettings !== undefined
    ? validatePanelSettingsPatch(safeBundle.panelSettings)
    : null;
  // Un archivo exportado no puede abrir el panel a la red si este equipo no lo cifra.
  if (nextPanelPatch?.lanEnabled && !lanAllowed) Object.assign(nextPanelPatch, { lanEnabled: false, host: '127.0.0.1' });
  if (nextPanelPatch?.lanEnabled && db.getAuthUser('owner')?.must_change) {
    throw new HttpInputError('Cambia primero la contraseña inicial antes de habilitar el acceso LAN mediante importación.');
  }

  const validatedOverrides = [];
  if (safeBundle.groupOverrides !== undefined) {
    if (!Array.isArray(safeBundle.groupOverrides)) {
      throw new HttpInputError('groupOverrides debe ser una lista.');
    }
    for (const entry of safeBundle.groupOverrides) {
      if (!entry || !validateGroupJid(entry.jid)) {
        throw new HttpInputError(`JID de grupo inválido en importación: ${entry?.jid || 'vacío'}`);
      }
      validatedOverrides.push({
        jid: entry.jid,
        config: validateGroupOverridePatch(entry.config || {}),
      });
    }
  }

  const validatedUsers = [];
  if (safeBundle.userPermissions !== undefined) {
    if (!Array.isArray(safeBundle.userPermissions)) throw new HttpInputError('userPermissions debe ser una lista.');
    for (const item of safeBundle.userPermissions) {
      const userId = String(item?.userId || '').trim();
      if (!userId || userId.length > 80) throw new HttpInputError('userId inválido en importación.');
      const rawPerms = item.permissions && typeof item.permissions === 'object' && !Array.isArray(item.permissions)
        ? item.permissions
        : {};
      const cleanPerms = {};
      for (const scopeKey of ['modules', 'commands']) {
        if (rawPerms[scopeKey] && typeof rawPerms[scopeKey] === 'object' && !Array.isArray(rawPerms[scopeKey])) {
          cleanPerms[scopeKey] = {};
          for (const [k, v] of Object.entries(rawPerms[scopeKey])) {
            if (typeof v === 'boolean' && k.length <= 40) cleanPerms[scopeKey][k] = v;
          }
        }
      }
      validatedUsers.push({
        userId,
        role: ['user', 'moderator', 'bot_admin'].includes(item.role) ? item.role : 'user',
        permissions: cleanPerms,
        blocked: Boolean(item.blocked),
      });
    }
  }

  const validatedCommands = [];
  if (safeBundle.commandPermissions !== undefined) {
    if (!Array.isArray(safeBundle.commandPermissions)) throw new HttpInputError('commandPermissions debe ser una lista.');
    for (const item of safeBundle.commandPermissions) {
      if (!item?.command || typeof item.command !== 'string') throw new HttpInputError('Comando inválido en importación.');
      const scope = item.scopeJid && item.scopeJid !== '*' ? item.scopeJid : '*';
      if (scope !== '*' && !validateGroupJid(scope)) throw new HttpInputError(`scopeJid inválido: ${scope}`);
      validatedCommands.push({
        command: item.command,
        scopeJid: scope,
        allowed: item.allowed !== false,
        allowedRoles: Array.isArray(item.allowedRoles) ? item.allowedRoles.map(String) : [],
      });
    }
  }

  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `pre-import-${Date.now()}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(previousSnapshot, null, 2), { mode: 0o600 });

  try {
    if (safeBundle.integration !== undefined) {
      store.save(nextIntegration);
      registry.configure(nextIntegration);
    }
    if (nextPanelPatch) {
      db.setSettings(nextPanelPatch);
    }
    if (safeBundle.groupOverrides !== undefined) {
      db.run('DELETE FROM cc_group_overrides', [], { immediate: false });
      for (const item of validatedOverrides) {
        db.setGroupOverride(item.jid, item.config);
      }
    }
    if (safeBundle.userPermissions !== undefined) {
      db.run('DELETE FROM cc_user_permissions', [], { immediate: false });
      for (const user of validatedUsers) {
        db.setUserPermission(user.userId, user);
      }
    }
    if (safeBundle.commandPermissions !== undefined) {
      db.run('DELETE FROM cc_command_permissions', [], { immediate: false });
      for (const cmd of validatedCommands) {
        db.setCommandPermission(cmd.command, cmd.scopeJid, {
          allowed: cmd.allowed,
          allowedRoles: cmd.allowedRoles,
        });
      }
    }
    db.flush();
  } catch (error) {
    try {
      store.save(previousIntegration);
      registry.configure(previousIntegration);
      if (previousSnapshot.panelSettings) db.setSettings(previousSnapshot.panelSettings);
      db.run('DELETE FROM cc_group_overrides', [], { immediate: false });
      for (const item of previousSnapshot.groupOverrides || []) {
        db.setGroupOverride(item.jid, item.config || {});
      }
      db.run('DELETE FROM cc_user_permissions', [], { immediate: false });
      for (const user of previousSnapshot.userPermissions || []) {
        db.setUserPermission(user.userId, user);
      }
      db.run('DELETE FROM cc_command_permissions', [], { immediate: false });
      for (const cmd of previousSnapshot.commandPermissions || []) {
        db.setCommandPermission(cmd.command, cmd.scopeJid || '*', {
          allowed: cmd.allowed !== false,
          allowedRoles: cmd.allowedRoles || [],
        });
      }
      db.flush();
    } catch {}
    throw new HttpInputError(`Fallo aplicando configuración importada; se restauró el estado previo: ${error.message}`, 500);
  }

  return {
    ok: true,
    backupFile,
    applied: {
      integration: safeBundle.integration !== undefined,
      panelSettings: Boolean(nextPanelPatch),
      groupOverrides: validatedOverrides.length,
      userPermissions: validatedUsers.length,
      commandPermissions: validatedCommands.length,
    },
  };
}

module.exports = { exportConfig, importConfig, DEFAULT_BACKUP_DIR };
