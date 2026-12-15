'use strict';

const { integrationStore } = require('../config/integration');
const { commandRegistry } = require('../core/commandRegistry');
const { buildCommandInventory } = require('../core/commandInventory');
const {
  DEFAULT_REFERENCE,
  scanWakaruCommands,
  compareWithShadow,
} = require('../scripts/audit-wakaru-reference');

const KNOWN_MAPPING = {
  menu: '#menu',
  sticker: '#s',
  soundsticker: '#s+a',
  toimg: '#toimg',
  hd: '#hd',
  ai: '#ai',
  play: '#play',
  ytmp3: '#ytmp3',
  ytmp4: '#ytmp4',
  spotify: '#spotify',
  soundcloud: '#soundcloud',
  tiktok: '#tiktok',
  instagram: '#instagram',
  facebook: '#facebook',
  pinterest: '#pinterest',
  twitter: '#twitter',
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

const NOT_IMPLEMENTED_REFERENCE = [
  { name: 'afk', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'aistatus', status: 'NO IMPLEMENTADO', reason: 'Sin comando equivalente en BOT-SHADOW; el estado de IA se consulta desde el Control Center o CLI.' },
  { name: 'autodl', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'brat', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'delete', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'eval', status: 'BLOQUEADO', reason: 'Evalúa código arbitrario; bloqueado por seguridad.' },
  { name: 'family100', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'groupstatus', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'mlbb', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'mode', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'remind', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'report', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'request', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'setlang', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'stats', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente en chat; métricas reales disponibles en Control Center.' },
  { name: 'toaudio', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
  { name: 'update', status: 'NO IMPLEMENTADO', reason: 'Las actualizaciones seguras se gestionan mediante utils/safeUpdate.js.' },
  { name: 'wiki', status: 'NO IMPLEMENTADO', reason: 'Sin equivalente implementado en BOT-SHADOW.' },
];

function getWakaruAudit({
  registry = commandRegistry,
  store = integrationStore,
  referenceRoot = DEFAULT_REFERENCE,
} = {}) {
  const inventory = buildCommandInventory(registry, store.get());
  const scanned = scanWakaruCommands(referenceRoot);
  if (scanned.found) {
    const items = compareWithShadow(scanned.commands, inventory);
    return {
      referenceFound: true,
      source: 'Wakaru/src/commands',
      items,
      notImplemented: items.filter(i => i.status === 'BLOQUEADO'),
    };
  }

  const shadowMap = new Map(inventory.map(item => [item.command.toLowerCase(), item]));
  const integrated = Object.entries(KNOWN_MAPPING).map(([name, adaptedCommand]) => {
    const match = shadowMap.get(adaptedCommand.toLowerCase());
    return {
      name,
      adaptedCommand,
      status: match?.status || 'NO IMPLEMENTADO',
      reason: match ? `Implementado en BOT-SHADOW (${adaptedCommand})` : 'No registrado en esta instancia.',
    };
  });

  return {
    referenceFound: false,
    source: 'Inventario verificado de BOT-SHADOW',
    items: [...integrated, ...NOT_IMPLEMENTED_REFERENCE],
    notImplemented: NOT_IMPLEMENTED_REFERENCE,
  };
}

module.exports = { getWakaruAudit, KNOWN_MAPPING, NOT_IMPLEMENTED_REFERENCE };
