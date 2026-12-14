'use strict';

require('../config/env').loadEnv();

function print(status, detail) {
  console.log(`[${status}] ${detail}`);
}

function resolveBase() {
  const value = String(process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').trim();
  let url;
  try { url = new URL(value); } catch { throw new Error('GROQ_BASE_URL no contiene una URL válida.'); }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('GROQ_BASE_URL debe usar HTTPS sin credenciales embebidas.');
  }
  return url;
}

async function boundedJson(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > 250_000) throw new Error('La respuesta de Groq excedió el límite permitido.');
  const text = await response.text();
  if (Buffer.byteLength(text) > 250_000) throw new Error('La respuesta de Groq excedió el límite permitido.');
  try { return JSON.parse(text); } catch { throw new Error('Groq devolvió JSON inválido.'); }
}

async function main() {
  let base;
  try {
    base = resolveBase();
  } catch (error) {
    print('ERROR DE CONFIGURACIÓN', error.message);
    process.exitCode = 1;
    return;
  }

  const key = String(process.env.GROQ_API_KEY || '').trim();
  const model = String(process.env.GROQ_MODEL || '').trim();
  print('CONFIGURACIÓN', `URL: ${base.origin}${base.pathname}; clave: ${key ? 'configurada' : 'no configurada'}; modelo: ${model || 'no configurado'}.`);

  if (!key) {
    print('CLAVE AUSENTE', 'Crea una clave en https://console.groq.com/keys y configúrala como GROQ_API_KEY en .env.');
    process.exitCode = 1;
    return;
  }

  const headers = {
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
  };

  let models;
  try {
    const response = await fetch(new URL('models', base.href.endsWith('/') ? base : `${base.href}/`), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    if (!response.ok) {
      if (response.status === 401) print('CLAVE RECHAZADA', 'Groq respondió 401. Revisa GROQ_API_KEY.');
      else if (response.status === 403) print('CLAVE SIN AUTORIZACIÓN', 'Groq respondió 403.');
      else if (response.status === 404) print('ENDPOINT NO DISPONIBLE', 'Groq respondió 404 para /models.');
      else if (response.status === 429) print('LÍMITE ALCANZADO', 'Groq respondió 429.');
      else if (response.status >= 500) print('SERVIDOR CAÍDO', `Groq respondió HTTP ${response.status}.`);
      else print('ERROR HTTP', `Groq respondió HTTP ${response.status}.`);
      process.exitCode = 1;
      return;
    }
    models = await boundedJson(response);
  } catch (error) {
    print(error.name === 'TimeoutError' ? 'TIMEOUT' : 'SERVIDOR CAÍDO',
      error.name === 'TimeoutError' ? 'El endpoint de modelos tardó demasiado.' : `No se pudo consultar Groq: ${error.message}.`);
    process.exitCode = 1;
    return;
  }

  const available = Array.isArray(models?.data) ? models.data.map(item => item?.id).filter(Boolean) : [];
  print('MODELOS DISPONIBLES', available.length ? available.join(', ') : 'La API no devolvió modelos.');
  if (!model) {
    print('MODELO NO CONFIGURADO', 'Configura GROQ_MODEL con un ID activo de la lista.');
    process.exitCode = 1;
    return;
  }
  if (!available.includes(model)) {
    print('MODELO NO DISPONIBLE', `GROQ_MODEL="${model}" no aparece entre los modelos activos.`);
    process.exitCode = 1;
    return;
  }
  print('MODELO DISPONIBLE', `GROQ_MODEL="${model}" está activo en la cuenta.`);

  if (String(process.env.GROQ_TEST_AI || '').toLowerCase() !== '1') {
    print('PRUEBA IA OMITIDA', 'Activa una consulta opcional con GROQ_TEST_AI=1.');
    return;
  }

  try {
    const response = await fetch(new URL('chat/completions', base.href.endsWith('/') ? base : `${base.href}/`), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Responde exactamente: Groq operativo.' }],
      }),
      signal: AbortSignal.timeout(60_000),
      redirect: 'error',
    });
    if (!response.ok) {
      if (response.status === 401) print('CLAVE RECHAZADA', 'Groq respondió 401.');
      else if (response.status === 403) print('CLAVE SIN AUTORIZACIÓN', 'Groq respondió 403.');
      else if (response.status === 404) print('MODELO O ENDPOINT NO DISPONIBLE', 'Groq respondió 404.');
      else if (response.status === 429) print('LÍMITE ALCANZADO', 'Groq respondió 429.');
      else if (response.status >= 500) print('SERVIDOR CAÍDO', `Groq respondió HTTP ${response.status}.`);
      else print('ERROR HTTP', `Groq respondió HTTP ${response.status}.`);
      process.exitCode = 1;
      return;
    }
    const result = await boundedJson(response);
    const content = result?.choices?.[0]?.message?.content;
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.filter(part => part?.type === 'text').map(part => part.text || '').join('\n')
        : '';
    print(text.trim() ? 'IA DISPONIBLE' : 'RESPUESTA VACÍA', text.trim() ? 'La consulta de Chat Completions fue válida.' : 'Groq no devolvió texto compatible.');
  } catch (error) {
    print(error.name === 'TimeoutError' ? 'TIMEOUT' : 'ERROR DE IA',
      error.name === 'TimeoutError' ? 'La consulta tardó demasiado.' : error.message);
    process.exitCode = 1;
  }
}

main();
