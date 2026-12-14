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

if (require.main === module) {
  try {
    const { inventory, failures } = auditCommands();
    const totals = inventory.reduce((result, item) => {
      result[item.status] = (result[item.status] || 0) + 1;
      return result;
    }, {});
    for (const item of inventory) {
      const suffix = item.requirements.length ? ` — ${item.requirements.join('; ')}` : '';
      console.log(`[${item.status}] ${item.command} -> ${item.plugin} (${item.permission})${suffix}`);
    }
    console.log(`\nTotal: ${inventory.length} entradas de comando/alias.`);
    console.log(`Estados: ${JSON.stringify(totals)}`);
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

module.exports = { auditCommands };
