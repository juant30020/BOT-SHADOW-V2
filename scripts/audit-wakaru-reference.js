'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_REFERENCE = path.resolve(__dirname, '..', '..', 'Wakaru');
const SHADOW_COMMAND = {
  menu: '#menu',
  sticker: '#s',
  soundsticker: '#s+a',
  toimg: '#toimg',
  hd: '#hd',
  ai: '#ai',
  play: '.play',
  ytmp3: '.ytmp3',
  ytmp4: '.ytmp4',
  spotify: '.spotify',
  soundcloud: '.soundcloud',
  tiktok: '.tiktok',
  instagram: '.instagram',
  facebook: '.facebook',
  pinterest: '.pinterest',
  twitter: '.twitter',
  antilink: '#antilink',
  welcome: '#welcome',
  goodbye: '#goodbye',
  hidetag: '#hidetag',
  kick: '#kick',
  add: '#add',
  promote: '#promote',
  demote: '#demote',
  antidelete: '#herramienta',
  prefix: '#prefijo',
  limit: '#limite',
};
const BLOCKED_UNSAFE = new Map([
  ['eval', 'Evalúa código arbitrario; no se habilita en un bot de WhatsApp.'],
]);

function commandFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) return commandFiles(file);
      return entry.isFile() && file.endsWith('.ts') && !file.endsWith('.d.ts') && !file.endsWith('index.ts')
        ? [file]
        : [];
    });
}

function parseCommand(file, source) {
  const object = source.match(/export\s+default\s*\{([\s\S]*?)^\}/m)?.[1];
  if (!object) return null;
  const name = object.match(/^\s*name:\s*['"`]([^'"`]+)['"`]/m)?.[1];
  if (!name) return null;
  const aliasesText = object.match(/^\s*aliases:\s*\[([^\]]*)\]/m)?.[1] || '';
  const aliases = [...aliasesText.matchAll(/['"`]([^'"`]+)['"`]/g)].map(match => match[1]);
  const desc = object.match(/^\s*desc:\s*['"`]([^'"`]*)['"`]/m)?.[1] || '';
  return { name, aliases, desc, category: path.basename(path.dirname(file)), file };
}

function scanWakaruCommands(referenceRoot = DEFAULT_REFERENCE) {
  const directory = path.join(referenceRoot, 'src', 'commands');
  if (!fs.existsSync(directory)) return { found: false, commands: [] };
  const commands = [];
  for (const file of commandFiles(directory)) {
    const command = parseCommand(file, fs.readFileSync(file, 'utf8'));
    if (command) commands.push(command);
  }
  return { found: true, commands: commands.sort((a, b) => a.name.localeCompare(b.name)) };
}

function compareWithShadow(commands, shadowInventory) {
  const shadow = new Map(shadowInventory.map(item => [item.command.toLowerCase(), item]));
  return commands.map(command => {
    const adaptedCommand = SHADOW_COMMAND[command.name];
    const unsafeReason = BLOCKED_UNSAFE.get(command.name);
    const current = adaptedCommand && shadow.get(adaptedCommand.toLowerCase());
    const status = unsafeReason
      ? 'BLOQUEADO'
      : current?.status || 'BLOQUEADO';
    return {
      ...command,
      adaptedCommand: adaptedCommand || null,
      status,
      reason: unsafeReason
        || (current
          ? `Implementación BOT-SHADOW asociada: ${adaptedCommand}${current.status === 'SIN PRUEBAS AUTOMATIZADAS' ? ', sin pruebas automatizadas vinculadas' : ''}.`
          : 'No existe una implementación equivalente registrada en BOT-SHADOW.'),
      evidenceScope: current?.evidenceScope || 'No se encontró evidencia automatizada para una implementación equivalente.',
    };
  });
}

if (require.main === module) {
  try {
    const reference = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_REFERENCE;
    const result = scanWakaruCommands(reference);
    if (!result.found) {
      console.error(`No se encontró el repositorio de referencia Wakaru: ${reference}`);
      process.exitCode = 2;
    } else {
      const { auditCommands } = require('./audit-commands');
      const compared = compareWithShadow(result.commands, auditCommands().inventory);
      for (const item of compared) {
        const aliases = item.aliases.length ? ` (alias: ${item.aliases.join(', ')})` : '';
        console.log(`[${item.status}] ${item.category}/${item.name}${aliases} — ${item.reason}`);
      }
      const totals = compared.reduce((counts, item) => {
        counts[item.status] = (counts[item.status] || 0) + 1;
        return counts;
      }, {});
      console.log(`\nWakaru: ${compared.length} comandos analizados. Estados: ${JSON.stringify(totals)}.`);
      console.log('El repositorio de referencia se leyó únicamente; no se modificó ni se ejecutó.');
    }
  } catch (error) {
    console.error(`No se pudo analizar Wakaru: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { DEFAULT_REFERENCE, scanWakaruCommands, compareWithShadow, parseCommand };
