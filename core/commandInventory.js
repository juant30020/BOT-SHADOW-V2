'use strict';

const { commandName } = require('./commandRegistry');

const CONFIGURATION_REQUIREMENTS = {
  ai: ['Clave de un proveedor de IA e internet'],
  groups: ['Activarlo en el grupo y que SHADOW sea administrador'],
  purga: ['Ser propietario de LA PURGA y tener los grupos vinculados'],
  play: ['Wakafy; yt-dlp para buscar por nombre'],
  spotify: ['Wakafy y yt-dlp para buscar canciones'],
  ytmp3: ['Wakafy; yt-dlp para buscar por nombre'],
  ytmp4: ['Wakafy; yt-dlp para buscar por nombre'],
  instagram: ['Wakafy'],
  facebook: ['Wakafy'],
  pinterest: ['Wakafy'],
  twitter: ['Wakafy'],
};

const SERVICE_REQUIREMENTS = {
  soundcloud: ['Que el servicio público de SoundCloud responda'],
  tiktok: ['Que el servicio externo de TikTok responda (yt-dlp de reserva)'],
  hd: ['Que iLoveIMG responda'],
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
  'group-tools': ['test/groups.test.cjs', 'test/overlord.test.cjs'],
  shadow: ['test/shadow.test.cjs', 'test/overlord.test.cjs'],
  social: ['test/social.test.cjs'],
  'admin-control': ['test/adminControl.test.cjs'],
};

/** Las seis clases de la auditoría, derivadas de hechos comprobables y no de una lista escrita a mano. */
function classify({ registered, handler, configRequirements, serviceRequirement, evidence }) {
  if (!registered || !handler) return 'DEFECTUOSO';
  if (!evidence.length) return 'INCOMPLETO';
  if (configRequirements.length) return 'FUNCIONAL CON CONFIGURACIÓN';
  return serviceRequirement ? 'FUNCIONAL CON MOCKS' : 'FUNCIONAL Y VERIFICADO';
}

function buildCommandInventory(registry, config) {
  const inventory = [];
  for (const plugin of registry.plugins) {
    const customAliases = registry.customAliases ? registry.customAliases(plugin, config) : [];
    const tokens = [...new Set([plugin.command, ...(plugin.aliases || []), ...customAliases])];
    for (const token of tokens) {
      const registered = registry.resolve(token) === plugin || registry.resolve(`${config.prefixes?.[0] || '#'}${commandName(token)}`) === plugin;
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
        classification: classify({ registered, handler: typeof plugin.handler === 'function', configRequirements, serviceRequirement, evidence }),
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
