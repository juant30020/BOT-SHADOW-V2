'use strict';

const fs = require('fs');
const { ENV_FILE } = require('./paths');

function parseValue(value) {
  const text = value.trim();
  if (!text) return '';
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    if (text.length < 2 || text.at(-1) !== quote) throw new Error('comillas sin cerrar');
    return text.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r');
  }
  return text.replace(/\s+#.*$/, '').trim();
}

function loadEnv(file = ENV_FILE, target = process.env) {
  let contents;
  try { contents = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw new Error(`No se pudo leer la configuración de entorno: ${error.message}`, { cause: error });
  }
  for (const [index, rawLine] of contents.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) throw new Error(`Línea ${index + 1} inválida en .env.`);
    const [, name, rawValue] = match;
    if (target[name] !== undefined) continue;
    try { target[name] = parseValue(rawValue); } catch (error) {
      throw new Error(`Línea ${index + 1} inválida en .env: ${error.message}.`);
    }
  }
  return true;
}

module.exports = { loadEnv, parseValue };
