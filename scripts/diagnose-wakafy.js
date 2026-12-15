'use strict';

require('../config/env').loadEnv();

const {
  resolveWakafyConfig,
  fetchJson,
} = require('../services/wakafyClient');

function redactLabel(config) {
  return config.isPublicKey ? 'clave pública compartida' : 'clave personal configurada';
}

function print(status, detail) {
  console.log(`[${status}] ${detail}`);
}

async function main() {
  let config;
  try {
    config = resolveWakafyConfig();
  } catch (error) {
    print('ERROR DE CONFIGURACIÓN', error.message);
    process.exitCode = 1;
    return;
  }

  print('CONFIGURACIÓN', `URL: ${config.base.origin}; autenticación: ${redactLabel(config)}.`);

  try {
    const response = await fetch(`${config.base.origin}/healthz`, {
      headers: { 'user-agent': 'BOT-SHADOW-diagnostico/1.0' },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    print(response.ok ? 'DISPONIBLE' : 'SERVIDOR CAÍDO', `/healthz respondió HTTP ${response.status}.`);
  } catch (error) {
    print('SERVIDOR CAÍDO', `No se pudo contactar /healthz: ${error.name === 'TimeoutError' ? 'tiempo agotado' : 'conexión fallida'}.`);
  }

  try {
    const account = await fetchJson(config, '/v1/auth/me', { timeoutMs: 15_000, retries: 0 });
    print('AUTENTICACIÓN VÁLIDA', `Cuenta: ${account.display_name || account.plan || 'identidad disponible'}, plan: ${account.plan || 'no informado'}.`);
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      print(error.status === 401 ? 'CLAVE RECHAZADA' : 'AUTENTICACIÓN NO AUTORIZADA', error.message);
    } else if (error.status === 429) {
      print('LÍMITE ALCANZADO', error.message);
    } else if (error.status >= 500) {
      print('SERVIDOR CAÍDO', error.message);
    } else {
      print('ENDPOINT NO DISPONIBLE', error.message);
    }
  }

  if (String(process.env.WAKAFY_TEST_AI || '').toLowerCase() === '1') {
    try {
      const result = await fetchJson(config, config.aiPath, {
        timeoutMs: 60_000,
        retries: 0,
        method: 'POST',
        body: {
          messages: [{ role: 'user', content: 'Responde exactamente: Wakafy operativo.' }],
          model: config.aiModel,
        },
      });
      print(typeof result?.text === 'string' && result.text.trim() ? 'IA DISPONIBLE' : 'ENDPOINT NO DISPONIBLE',
        typeof result?.text === 'string' && result.text.trim() ? 'La respuesta de IA fue válida.' : 'La respuesta no incluyó text.');
    } catch (error) {
      if (error.status === 429) print('LÍMITE ALCANZADO', error.message);
      else if (error.status >= 500) print('SERVIDOR CAÍDO', error.message);
      else if (error.status === 401 || error.status === 403) print('CLAVE RECHAZADA', error.message);
      else print('ENDPOINT NO DISPONIBLE', error.message);
    }
  } else {
    print('PRUEBA IA OMITIDA', 'Activa una sola petición con WAKAFY_TEST_AI=1.');
  }

  print('COMPLETADO', 'Diagnóstico sin iniciar WhatsApp ni exponer claves completas.');
}

if (require.main === module) main();

module.exports = { redactLabel };
