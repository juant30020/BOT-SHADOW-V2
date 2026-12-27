'use strict';

const { CommandRegistry } = require('../core/commandRegistry');
const { integrationStore } = require('../config/integration');
const { loadPlugins } = require('../core/pluginCatalog');
const { buildCommandInventory, validateCommandInventory, validateCommandHelp } = require('../core/commandInventory');
const { HELP } = require('../plugins/menu');

function auditCommands({ registry = new CommandRegistry(integrationStore), config = integrationStore.get() } = {}) {
  loadPlugins(registry);
  const inventory = buildCommandInventory(registry, config);
  const failures = [
    ...validateCommandInventory(inventory),
    ...validateCommandHelp(registry, HELP),
  ];
  return { inventory, failures };
}

const PERMISSIONS = { owner: 'Propietario', admin: 'Administración del bot', 'chat policy': 'Quien use el chat' };

/** docs/COMANDOS.md sale del registro real: `node scripts/audit-commands.js --docs`. */
function toMarkdown(inventory) {
  const cell = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
  const groups = new Map();
  for (const item of inventory) {
    const help = HELP[item.command.slice(1)] || ['otros', '', item.command];
    if (!groups.has(help[0])) groups.set(help[0], []);
    groups.get(help[0]).push(`| \`${cell(help[2])}\` | ${cell(help[1])} | ${PERMISSIONS[item.permission] || 'Según el módulo y el grupo'} | ${item.classification} | ${cell(item.requirements.join('; ')) || '—'} |`);
  }
  return `# Comandos de SHADOW

Generado con \`node scripts/audit-commands.js --docs\`; no lo edites a mano. Se muestra el prefijo \`#\`, que puede cambiarse.

- **FUNCIONAL Y VERIFICADO**: sus pruebas automáticas pasan y no depende de nada externo.
- **FUNCIONAL CON CONFIGURACIÓN**: sus pruebas pasan, pero necesita lo indicado en la última columna.
- **FUNCIONAL CON MOCKS**: probado con respuestas simuladas; el servicio externo real no se ha comprobado.

Ninguna de estas pruebas usa un WhatsApp real.
${[...groups].map(([name, rows]) => `\n## ${name[0].toUpperCase()}${name.slice(1)}\n\n| Uso | Qué hace | Quién | Estado | Necesita |\n|---|---|---|---|---|\n${rows.join('\n')}\n`).join('')}`;
}

if (require.main === module) {
  try {
    const { inventory, failures } = auditCommands();
    const totals = inventory.reduce((result, item) => {
      result[item.classification] = (result[item.classification] || 0) + 1;
      return result;
    }, {});
    for (const item of inventory) {
      const suffix = item.requirements.length ? ` — ${item.requirements.join('; ')}` : '';
      console.log(`[${item.classification}] ${item.command} -> ${item.plugin} (${item.permission})${suffix}`);
    }
    if (process.argv.includes('--docs')) {
      // El prefijo y los alias personales no deben acabar en la guía.
      const plain = auditCommands({ registry: new CommandRegistry({ get: () => ({ prefixes: ['#'], aliases: {} }) }), config: { ...integrationStore.get(), prefixes: ['#'], aliases: {} } });
      const file = require('path').join(__dirname, '..', 'docs', 'COMANDOS.md');
      require('fs').mkdirSync(require('path').dirname(file), { recursive: true });
      require('fs').writeFileSync(file, toMarkdown(plain.inventory));
    }
    console.log(`\nTotal: ${inventory.length} entradas de comando/alias.`);
    console.log(`Clasificación: ${JSON.stringify(totals)}`);
    if (failures.length) {
      console.error(`\nFallos de auditoría:\n- ${failures.join('\n- ')}`);
      process.exitCode = 1;
    } else {
      console.log('Registro, aliases y handlers: consistentes.');
    }
  } catch (error) {
    console.error(`No se pudo auditar el registro de comandos: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { auditCommands, toMarkdown };
