'use strict';

const { commandName } = require('./commandRegistry');

const CONFIGURATION_REQUIREMENTS = {
  ai: ['AI provider credentials and network access'],
  groups: ['Per-group opt-in and applicable WhatsApp administrator privileges'],
  purga: ['Authorized Purga owner and linked principal/admin groups'],
  play: ['Wakafy API credentials; yt-dlp for name-based YouTube search'],
  spotify: ['Wakafy API credentials and yt-dlp for track searches'],
  ytmp3: ['Wakafy API credentials; yt-dlp for name-based YouTube search'],
  ytmp4: ['Wakafy API credentials; yt-dlp for name-based YouTube search'],
  instagram: ['Wakafy API credentials'],
  facebook: ['Wakafy API credentials'],
  pinterest: ['Wakafy API credentials'],
  twitter: ['Wakafy API credentials'],
};

const SERVICE_REQUIREMENTS = {
  soundcloud: ['Availability of SoundCloud public endpoints; no API credential is configured'],
  tiktok: ['Availability and terms of the third-party TikTok downloader'],
  hd: ['Availability and current terms of iLoveIMG'],
};

const TEST_EVIDENCE = {
  purga: ['test/purga.test.cjs'],
  '#s': ['test/stickers.test.cjs', 'test/receive.test.cjs'],
  '#toimg': ['test/mediaCommands.test.cjs'],
  '#tomp4': ['test/mediaCommands.test.cjs'],
  '#s-name': ['test/mediaCommands.test.cjs'],
  '#recortar': ['test/mediaCommands.test.cjs'],
  help: ['test/menu.test.cjs', 'test/commandAudit.test.cjs'],
  '#grupos': ['test/ownerCommands.test.cjs'],
  'module-management': ['test/integration.test.cjs'],
  ai: ['test/ai.test.cjs'],
  play: ['test/downloads.test.cjs'],
  spotify: ['test/downloads.test.cjs'],
  ytmp3: ['test/downloads.test.cjs'],
  ytmp4: ['test/downloads.test.cjs'],
  soundcloud: ['test/downloads.test.cjs'],
  tiktok: ['test/downloads.test.cjs'],
  instagram: ['test/downloads.test.cjs'],
  facebook: ['test/downloads.test.cjs'],
  pinterest: ['test/downloads.test.cjs'],
  twitter: ['test/downloads.test.cjs'],
  hd: ['test/hd.test.cjs'],
  'group-tools': ['test/groups.test.cjs'],
};

function buildCommandInventory(registry, config) {
  const inventory = [];
  for (const plugin of registry.plugins) {
    const customAliases = config.aliases?.[plugin.id || plugin.command] || [];
    const tokens = [...new Set([plugin.command, ...(plugin.aliases || []), ...customAliases])];
    for (const token of tokens) {
      const registered = registry.resolve(token) === plugin;
      const configRequirements = CONFIGURATION_REQUIREMENTS[plugin.module]
        ? CONFIGURATION_REQUIREMENTS[plugin.module]
        : CONFIGURATION_REQUIREMENTS[plugin.id]
          ? CONFIGURATION_REQUIREMENTS[plugin.id]
          : CONFIGURATION_REQUIREMENTS[plugin.command] || [];
      const requirements = [
        ...configRequirements,
        ...(SERVICE_REQUIREMENTS[plugin.id] || []),
      ];
      const evidence = TEST_EVIDENCE[plugin.id] || TEST_EVIDENCE[plugin.command] || [];
      const serviceRequirement = (SERVICE_REQUIREMENTS[plugin.id] || []).length > 0;
      const status = !registered || typeof plugin.handler !== 'function'
        ? 'NO FUNCIONAL'
        : configRequirements.length
          ? 'REQUIERE CONFIGURACIÓN'
          : evidence.length
            ? serviceRequirement ? 'PROBADO CON MOCK' : 'PROBADO AUTOMÁTICAMENTE'
            : 'SIN PRUEBAS AUTOMATIZADAS';
      inventory.push({
        command: token,
        plugin: plugin.id || plugin.command,
        handler: typeof plugin.handler === 'function',
        registered,
        permission: plugin.ownerOnly ? 'owner' : plugin.module || 'chat policy',
        requirements,
        testEvidence: evidence,
        status,
        evidenceScope: evidence.length
          ? 'La suite indicada prueba lógica automatizada; no prueba un chat real de WhatsApp.'
          : 'No hay una suite de comportamiento vinculada a este plugin.',
      });
    }
  }
  return inventory.sort((a, b) => a.command.localeCompare(b.command, 'es'));
}

function validateCommandInventory(inventory) {
  const failures = [];
  const seen = new Set();
  for (const item of inventory) {
    const key = item.command.toLocaleLowerCase();
    if (seen.has(key)) failures.push(`Comando/alias duplicado: ${item.command}`);
    seen.add(key);
    if (!item.registered) failures.push(`Comando/alias no resuelve al plugin: ${item.command}`);
    if (!item.handler) failures.push(`Handler ausente: ${item.command}`);
  }
  return failures;
}

function validateCommandHelp(registry, help) {
  const missing = [];
  for (const plugin of registry.plugins) {
    for (const token of [plugin.command, ...(plugin.aliases || [])]) {
      if (!help[commandName(token)]) {
        missing.push(`Falta descripción de ayuda para ${token}`);
      }
    }
  }
  return missing;
}

module.exports = { buildCommandInventory, validateCommandInventory, validateCommandHelp, TEST_EVIDENCE };
