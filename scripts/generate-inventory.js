'use strict';

const fs = require('fs');
const path = require('path');
const { integrationStore } = require('../config/integration');
const { CommandRegistry } = require('../core/commandRegistry');
const { loadPlugins } = require('../core/pluginCatalog');
const { buildCommandInventory } = require('../core/commandInventory');
const { scanWakaruCommands, compareWithShadow } = require('./audit-wakaru-reference');
const { auditCommands } = require('./audit-commands');

const ROOT = path.resolve(__dirname, '..');
const PREFIX = integrationStore.get().prefixes[0];

function inventoryRow(item) {
  const name = item.command.replace(/^[.#/]+/, '');
  return `| ${PREFIX}${name} | ${item.plugin} | ${item.permission} | ${item.handler ? 'Sí' : 'No'} | ${item.status} |`;
}

function generate() {
  const registry = new CommandRegistry(integrationStore);
  loadPlugins(registry);
  const config = integrationStore.get();
  const inventory = buildCommandInventory(registry, config);
  const wakaru = scanWakaruCommands(path.resolve(ROOT, '..', 'Wakaru'));
  const wakaruInventory = auditCommands().inventory;
  const wakaruRows = wakaru.found ? compareWithShadow(wakaru.commands, wakaruInventory) : [];

  const categories = new Map();
  for (const item of inventory) {
    const category = item.plugin === 'purga' ? 'LA PURGA'
      : item.plugin === 'ai' ? 'Inteligencia artificial'
        : item.permission === 'owner' || item.permission === 'owner-tools' ? 'Propietario'
          : item.permission === 'group-tools' || item.permission === 'groups' ? 'Herramientas de grupo'
            : item.plugin.includes('download') || item.plugin.includes('play') ? 'Descargas'
              : item.plugin === 'hd' ? 'HD e imágenes'
                : item.plugin === 'help' ? 'General y ayuda'
                  : 'Stickers y multimedia';
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category).push(item);
  }

  const inventoryLines = [
    '# Inventario completo de SHADOW',
    '',
    `Prefijo actual: \`${PREFIX}\``,
    '',
    '| Comando | Módulo | Permiso | Handler | Estado |',
    '|---|---|---|---|---|',
  ];
  for (const [category, items] of categories) {
    inventoryLines.push('', `## ${category}`, '');
    inventoryLines.push('| Comando | Módulo | Permiso | Handler | Estado |', '|---|---|---|---|---|');
    for (const item of items) inventoryLines.push(inventoryRow(item));
  }
  const inventoryTotals = inventory.reduce((result, item) => {
    result[item.status] = (result[item.status] || 0) + 1;
    return result;
  }, {});
  inventoryLines.push('', '## Resumen', '',
    `- Entradas de comando/alias registradas: ${inventory.length}`,
    `- Estados: ${JSON.stringify(inventoryTotals)}`,
    '',
    'PROBADO AUTOMÁTICAMENTE y PROBADO CON MOCK no significan que se haya validado una sesión real de WhatsApp o un servicio externo.',
  );
  inventoryLines.push('', '## Funciones automáticas', '',
    '| Función | Implementación | Estado |',
    '|---|---|---|',
    '| Bienvenidas automáticas | plugins/groups.js → handleParticipantUpdate | IMPLEMENTADA; requiere verificación real de WhatsApp |',
    '| Despedidas automáticas | plugins/groups.js → handleParticipantUpdate | IMPLEMENTADA; requiere verificación real de WhatsApp |',
    '| Antienlaces | plugins/groups.js → observeMessage | IMPLEMENTADA |',
    '| Antieliminación | plugins/groups.js → handleMessageUpdate/handleMessageDelete | IMPLEMENTADA |',
    '| Reconexión | index.js → scheduleReconnect | IMPLEMENTADA; no inicia WhatsApp en esta auditoría |',
    '| Bloqueo de instancia | utils/instanceLock.js | PROBADO AUTOMÁTICAMENTE |',
  );
  fs.writeFileSync(path.join(ROOT, 'INVENTARIO_COMPLETO_SHADOW.md'), inventoryLines.join('\n') + '\n');

  const totals = inventory.reduce((result, item) => {
    result[item.status] = (result[item.status] || 0) + 1;
    return result;
  }, {});
  const report = [
    '# Informe funcional de SHADOW',
    '',
    '| Comando | Módulo | Implementado | Evidencia automatizada | Dependencia externa | Permisos | Estado |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const item of inventory) {
    const external = item.requirements.length ? item.requirements.join('; ') : 'No requiere integración externa';
    const test = item.testEvidence.length ? item.testEvidence.join(', ') : 'Sin prueba vinculada';
    const implemented = item.registered && item.handler ? 'Sí' : 'No';
    report.push(`| ${item.command} | ${item.plugin} | ${implemented} | ${test} | ${external} | ${item.permission} | ${item.status} |`);
  }
  const wakaruTotals = wakaruRows.reduce((result, item) => {
    result[item.status] = (result[item.status] || 0) + 1;
    return result;
  }, {});
  report.push('', '## Resumen', '',
    `- Entradas de comando/alias: ${inventory.length}`,
    `- Entradas con estado registrado: ${inventory.filter(item => item.registered).length}`,
    `- Estados: ${JSON.stringify(totals)}`,
    `- Comandos Wakaru analizados: ${wakaruRows.length}`,
    `- Estados Wakaru: ${JSON.stringify(wakaruTotals)}`,
    '',
    '## Interpretación de resultados',
    '- PROBADO AUTOMÁTICAMENTE indica pruebas de código asociadas; no acredita una sesión de WhatsApp ni una API real.',
    '- PROBADO CON MOCK indica que la suite simula un servicio externo; no acredita disponibilidad de ese servicio.',
    '- REQUIERE CONFIGURACIÓN identifica credenciales, herramientas o permisos necesarios.',
    '- SIN PRUEBAS AUTOMATIZADAS significa que no hay una prueba de comportamiento vinculada al comando.',
    '- NO FUNCIONAL identifica un comando sin registro o handler válido.',
    '',
    '## Limitaciones',
    '- Groq solo se prueba con credenciales reales si existe GROQ_API_KEY.',
    '- Las operaciones reales de WhatsApp no se ejecutaron.',
    '- Las descargas externas no se ejecutan en pruebas unitarias normales.',
  );
  fs.writeFileSync(path.join(ROOT, 'INFORME_FUNCIONALIDAD_SHADOW.md'), report.join('\n') + '\n');

  const plan = [
    '# Plan de pruebas manuales de WhatsApp',
    '',
    'No ejecutar contra grupos reales durante esta auditoría.',
    '',
    '| Orden | Prueba | Permiso | Resultado esperado |',
    '|---|---|---|---|',
    '| 1 | Vincular una cuenta de prueba | Propietario | SHADOW muestra Bot Conectado una sola vez |',
    '| 2 | Enviar #menu y #ayuda | Usuario normal | Menú generado desde el registro |',
    '| 3 | Enviar #prefijo ! | Propietario | Todos los comandos responden con ! |',
    '| 4 | Enviar .play y /purga | Usuario normal | Sin ejecución; prefijos antiguos rechazados |',
    '| 5 | Entrar y salir de un grupo | Grupo de prueba | Bienvenida/despedida una sola vez |',
    '| 6 | Activar welcome/goodbye texto | Administrador | Mensaje personalizado persistente |',
    '| 7 | #kick @usuario | Usuario normal | Denegado |',
    '| 8 | #kick @usuario | Administrador autorizado | Acción ejecutada solo si el bot administra el grupo |',
    '| 9 | #ai hola | Groq configurado | Respuesta real y memoria registrada |',
    '| 10 | #play una canción | Wakafy/yt-dlp | Audio recibido o error comprensible |',
    '| 11 | #hd con imagen | iLoveIMG | Imagen mejorada recibida |',
    '| 12 | #purga ayuda | Propietario | Ayuda y autorización central |',
  ];
  fs.writeFileSync(path.join(ROOT, 'PLAN_PRUEBAS_WHATSAPP.md'), plan.join('\n') + '\n');
}

if (require.main === module) generate();
module.exports = { generate };
