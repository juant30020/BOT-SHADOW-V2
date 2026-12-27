// El bot y su inteligencia: comandos, módulos, descargas, IA y proveedores.
import { ago, api, ask, bars, bytes, card, confirm, dayColumns, empty, field, html, ms, num, patch, plural, post, raw, table, tag, toggle, when } from './ui.js';
import { MODULES } from './views-operate.js';

const q = value => encodeURIComponent(value);
const STATUS = { 'FUNCIONAL Y VERIFICADO': ['Verificado', 'ok'], 'FUNCIONAL CON CONFIGURACIÓN': ['Necesita configuración', 'blue'], 'FUNCIONAL CON MOCKS': ['Probado sin el servicio real', 'blue'], DEFECTUOSO: ['Defectuoso', 'bad'], INCOMPLETO: ['Sin pruebas propias', 'warn'], OBSOLETO: ['Obsoleto', 'warn'] };

const comandos = {
  title: 'Comandos', subtitle: 'Permisos, alias y estado de cada uno',
  load: async () => { const [list, permissions, usage] = await Promise.all([api('/api/commands'), api('/api/permissions'), api('/api/telemetry')]); return { ...list, permissions: permissions.commands, usage: usage.usage.topCommands }; },
  render({ data, params }) {
    const words = (params.get('q') || '').toLowerCase(); const kind = params.get('tipo') || '';
    const main = data.items.filter(item => item.isPrimary);
    const kinds = [...new Set(main.map(item => item.category))].sort();
    const aliases = item => data.items.filter(other => other.canonical === item.canonical && !other.isPrimary).map(other => other.command);
    const shown = main.filter(item => (!kind || item.category === kind) && (!words || `${item.command} ${item.description} ${aliases(item).join(' ')}`.toLowerCase().includes(words)));
    const blocked = item => data.permissions.some(rule => rule.scopeJid === '*' && !rule.allowed && [item.command, item.command.replace(/^#/, '')].includes(rule.command));
    return html`${card('', html`<form class="filters" data-submit="find"><input name="q" type="search" value="${params.get('q') || ''}" placeholder="Buscar comando" aria-label="Buscar comando"><select name="tipo" aria-label="Categoría" data-change="kind"><option value="">Todas las categorías</option>${kinds.map(item => html`<option ${raw(item === kind ? 'selected' : '')}>${item}</option>`)}</select><button class="btn">Buscar</button></form>`)}
      ${card(plural(shown.length, 'comando'), shown.length ? html`<div class="list">${shown.map(item => {
        const [text, tone] = STATUS[item.classification] || [item.classification, ''];
        return html`<div><div class="grow"><b>${item.command.replace(/^#/, data.prefix)}</b> ${item.ownerOnly && tag('Solo propietario')}<p class="soft">${item.description}</p><small class="wrap">${[item.usage.replaceAll('#', data.prefix), aliases(item).length && `También: ${aliases(item).join(', ')}`].filter(Boolean).join(' · ')}</small></div>${tag(text, tone)}<button class="btn small" data-act="alias" data-key="${item.command}">Alias</button><label class="switch"><input type="checkbox" role="switch" aria-label="Activar ${item.command}" data-change="allow" data-key="${item.command}" ${raw(blocked(item) ? '' : 'checked')} ${raw(item.ownerOnly ? 'disabled' : '')}></label></div>`;
      })}</div>` : empty('Ningún comando coincide'), { flush: true, text: 'Un comando apagado sigue disponible solo para el propietario.' })}`;
  },
  actions: {
    find: ({ values, go }) => go('comandos', values),
    kind: ({ values, params, go }) => go('comandos', { q: params.get('q') || '', tipo: values }),
    async allow({ key, values }) { await api('/api/permissions/commands', { method: 'PUT', body: { command: key, allowed: values } }); return values ? `${key} activado` : `${key} apagado para los demás`; },
    async alias({ key, data, reload }) {
      const item = data.items.find(entry => entry.command === key);
      const values = await ask({ title: `Alias de ${key}`, text: item.customAliases.length ? `Añadidos por ti: ${item.customAliases.join(', ')}` : 'Otro nombre para el mismo comando.', fields: [{ name: 'alias', label: 'Nuevo alias, sin prefijo', required: !item.customAliases.length, pattern: '\\S+', hint: item.customAliases.length ? 'Déjalo vacío para borrar los que añadiste.' : '' }], ok: 'Guardar' });
      if (!values) return;
      await api(`/api/commands/${q(key)}/aliases`, values.alias ? { method: 'PUT', body: values } : { method: 'DELETE' });
      await reload();
      return 'Alias guardados';
    },
  },
};

const NOTIFY = { errors: 'Errores', purga: 'LA PURGA', connection: 'Conexión', security: 'Seguridad', activity: 'Actividad', downloads: 'Descargas' };
const modulos = {
  title: 'Plugins y módulos', subtitle: 'Cada uno se carga y falla por separado',
  load: async () => { const [plugins, modules] = await Promise.all([api('/api/plugins'), api('/api/modules')]); return { ...plugins, state: modules }; },
  render({ data }) {
    const broken = data.items.filter(item => !item.ok);
    return html`<div class="grid">
      ${card('Módulos', html`${['downloads', 'ai', 'hd', 'groups'].map(key => toggle({ act: 'module', key, label: MODULES[key], on: data.modules[key] }))}`, { cls: 'c6', text: 'Apagar un módulo lo desactiva en todos los chats, salvo para el propietario.' })}
      ${card('Avisos por WhatsApp', html`${Object.entries(data.state.notifications).map(([key, on]) => toggle({ act: 'notify', key, label: NOTIFY[key] || key, on }))}`, { cls: 'c6', text: 'Qué te cuenta SHADOW en el grupo administrativo o en tu chat.' })}
      ${card(broken.length ? plural(broken.length, 'archivo con error', 'archivos con error') : `${plural(data.items.length, 'archivo')} sin errores`, table(['Archivo', 'Comandos', 'Carga', 'Estado'], data.items.map(item => [html`<b>${item.name}</b>${item.error && html`<br><small class="wrap">${item.error}</small>`}`, html`<span class="wrap">${item.commands.join(', ') || 'Ninguno'}</span>`, ms(item.loadMs), item.ok ? tag('Activo', 'ok') : tag('No cargó', 'bad')])), { flush: true, text: 'Si un archivo falla, los demás siguen funcionando.' })}
    </div>`;
  },
  actions: {
    async module({ key, values }) { await patch(`/api/modules/${key}`, { enabled: values }); return `${MODULES[key]}: ${values ? 'activado' : 'apagado'}`; },
    async notify({ key, values }) { await patch(`/api/notifications/categories/${key}`, { enabled: values }); return 'Guardado'; },
  },
};

const descargas = {
  title: 'Descargas', subtitle: 'Historial real y archivos temporales',
  load: async params => { const query = new URLSearchParams({ limit: 50, platform: params.get('plataforma') || '', status: params.get('estado') || '', search: params.get('q') || '' }); const [list, usage] = await Promise.all([api(`/api/downloads?${query}`), api('/api/telemetry')]); return { ...list, stats: usage.usage.downloads }; },
  render({ data, params }) {
    const all = data.stats.reduce((sum, item) => sum + item.total, 0); const failed = data.stats.reduce((sum, item) => sum + item.failed, 0);
    return html`<div class="grid stretch">
      ${card('Por plataforma, 14 días', bars(data.stats.map(item => ({ label: item.platform, value: item.total, note: item.failed ? `${item.failed} fallidas` : '' }))), { cls: 'c4' })}
      ${card('Resultado', html`<dl class="facts"><div><dt>Completadas</dt><dd>${all ? `${Math.round(((all - failed) / all) * 100)}%` : 'Sin datos'}</dd></div><div><dt>Descargado</dt><dd>${bytes(data.stats.reduce((sum, item) => sum + item.bytes, 0))}</dd></div></dl>`, { cls: 'c4' })}
      ${card('Archivos temporales', html`<dl class="kv"><dt>Archivos</dt><dd>${num(data.tempStats.files ?? data.tempStats.count)}</dd><dt>Espacio</dt><dd>${bytes(data.tempStats.bytes ?? data.tempStats.totalBytes)}</dd><dt>Se borran a las</dt><dd>${data.tempMaxAgeHours} h</dd></dl><div class="row end"><button class="btn small" data-act="clean">Borrar los viejos ahora</button></div>`, { cls: 'c4' })}</div>
      ${card(plural(data.total, 'descarga'), html`<form class="filters" data-submit="find"><input name="q" type="search" value="${params.get('q') || ''}" placeholder="Título o enlace" aria-label="Buscar"><select name="plataforma" aria-label="Plataforma"><option value="">Todas</option>${data.stats.map(item => html`<option ${raw(params.get('plataforma') === item.platform ? 'selected' : '')}>${item.platform}</option>`)}</select><select name="estado" aria-label="Estado"><option value="">Cualquier estado</option><option value="ok" ${raw(params.get('estado') === 'ok' ? 'selected' : '')}>Completadas</option><option value="error" ${raw(params.get('estado') === 'error' ? 'selected' : '')}>Fallidas</option></select><button class="btn">Filtrar</button></form>
        ${table(['Contenido', 'Pidió', 'Tamaño', 'Tardó', 'Cuándo', 'Estado'], data.items.map(item => [html`<div><b class="wrap">${item.title || item.query_or_url}</b><br><small>${item.command}${item.error_message ? ` · ${item.error_message}` : ''}</small></div>`, item.sender || 'Desconocido', item.size_bytes ? bytes(item.size_bytes) : 'Sin dato', item.latency_ms ? ms(item.latency_ms) : 'Sin dato', when(item.created_at), item.status === 'ok' ? tag('Lista', 'ok') : tag('Falló', 'bad')]), 'No hay descargas con ese filtro')}`)}`;
  },
  actions: {
    find: ({ values, go }) => go('descargas', values),
    async clean({ reload }) { const { removed } = await post('/api/downloads/cleanup'); await reload(); return `Limpieza hecha: ${num(removed.files ?? removed.removed ?? removed.count ?? 0)} archivos`; },
  },
};

const REASONS = { auth: 'Clave no válida', forbidden: 'Sin permiso', model: 'Modelo no disponible', quota: 'Cuota agotada', rate: 'Límite por minuto', size: 'Mensaje demasiado largo', timeout: 'No respondió a tiempo', network: 'Sin conexión', server: 'Fallo del proveedor', config: 'Falta configurar', empty: 'Respuesta vacía' };
const ia = {
  title: 'IA', subtitle: 'Comportamiento, límites, memoria y personalidad',
  load: async () => { const [state, providers] = await Promise.all([api('/api/ai'), api('/api/providers')]); return { ...state, behavior: providers.behavior }; },
  render({ data: d }) {
    const b = d.behavior; const days = d.usage.days; const today = days.at(-1);
    return html`<div class="grid stretch">
      ${card('Uso de hoy', html`<dl class="facts"><div><dt>Consultas</dt><dd>${num(today?.requests)}</dd></div><div><dt>Tokens</dt><dd>${num(today?.tokens)}</dd></div><div><dt>Personas</dt><dd>${num(today?.people)}</dd></div></dl>`, { cls: 'c4' })}
      ${card('Consultas por día', dayColumns(days.map(day => ({ ...day, day: day.date })), { value: day => day.requests, label: 'Consultas por día' }), { cls: 'c4' })}
      ${card('Orden de respuesta', html`<div class="list tight">${d.order.map((name, i) => html`<div><span class="led ${d.health.some(item => item.provider === name && item.pausedUntil) ? 'warn' : 'ok'}"></span><span class="grow">${name}</span><small>${i ? 'Respaldo' : 'Principal'}</small></div>`)}</div>${d.health.map(item => html`<p class="muted">${item.provider} · ${item.model || 'modelo'}: ${REASONS[item.kind] || 'Fallo'} ${ago(item.lastFailureAt)}</p>`)}${d.health.length > 0 && html`<button class="btn small" data-act="resume">Reintentar todos ahora</button>`}`, { cls: 'c4' })}</div>
      <div class="grid">
      ${card('Probar la IA', html`<form class="stack" data-submit="ask">${field({ name: 'prompt', label: 'Mensaje', type: 'textarea', required: true, maxlength: 2000, value: d.prompt || '' })}<button class="btn primary">Preguntar</button></form>${d.reply && html`<div class="notice ${d.reply.ok ? 'ok' : 'bad'}"><p class="wrap">${d.reply.answer || d.reply.error}</p><small>${d.reply.ok ? `${d.reply.provider} · ${d.reply.model}${d.reply.fallback ? ' (respaldo)' : ''} · ` : ''}${ms(d.reply.latencyMs)}</small></div>`}`, { cls: 'c5', text: 'Usa la misma cadena de proveedores que responde en WhatsApp. No envía nada a ningún chat.' })}
      ${card('Límites y comportamiento', html`<form class="stack" data-submit="behavior"><div class="fields">
        ${field({ name: 'fallback', label: 'Si el principal falla', value: b.fallback, options: [['auto', 'Usar los que tengan clave propia'], ['off', 'No usar otro'], ...(!['auto', 'off'].includes(b.fallback) ? [b.fallback] : [])] })}
        ${field({ name: 'timeoutSeconds', label: 'Espera máxima (segundos)', type: 'number', min: 5, max: 120, value: b.timeoutSeconds })}
        ${field({ name: 'maxOutputTokens', label: 'Largo máximo (tokens)', type: 'number', min: 128, max: 8192, value: b.maxOutputTokens })}
        ${field({ name: 'memoryTurns', label: 'Memoria (turnos)', type: 'number', min: 1, max: 20, value: b.memoryTurns })}
        ${field({ name: 'userDailyLimit', label: 'Consultas diarias por persona', type: 'number', min: 0, max: 10000, value: b.userDailyLimit, hint: '0 es sin límite' })}
        ${field({ name: 'totalDailyLimit', label: 'Consultas diarias en total', type: 'number', min: 0, max: 100000, value: b.totalDailyLimit, hint: '0 es sin límite' })}
      </div><button class="btn primary">Guardar</button></form>`, { cls: 'c7' })}
      ${[['soul', 'Personalidad', 'Cómo habla SHADOW. Se guarda una copia antes de cada cambio.'], ['memory', 'Notas de los grupos', 'Lo que SHADOW recuerda de cada grupo. Se envía al proveedor de IA con cada consulta.']].map(([name, title, text]) => card(title, html`<form class="stack" data-submit="document" data-key="${name}"><textarea class="tall" name="text" aria-label="${title}">${d.documents[name]}</textarea><button class="btn">Guardar</button></form>`, { cls: 'c6', text }))}</div>`;
  },
  actions: {
    async ask({ values, data, repaint }) { data.prompt = values.prompt; data.reply = await post('/api/ai/ask', values); document.activeElement?.blur(); repaint(); },
    async behavior({ values, reload }) { await patch('/api/providers', values); await reload(); return 'Guardado. Ya está en uso.'; },
    async document({ key, values, data }) { await api('/api/ai/document', { method: 'PUT', body: { name: key, text: values.text } }); data.documents[key] = values.text; return 'Guardado. Se usa desde la próxima consulta.'; },
    async resume({ reload }) { await post('/api/ai/resume'); await reload(); return 'Los proveedores vuelven a intentarse'; },
  },
};

const secret = (name, label, configured) => field({ name, label, type: 'password', autocomplete: 'off', placeholder: configured ? 'Guardada. Escribe otra para cambiarla' : 'Sin configurar' });
const proveedores = {
  title: 'Proveedores y modelos', subtitle: 'Claves, direcciones y pruebas reales',
  load: () => api('/api/providers'),
  render({ data: d }) {
    const { groq, openaiCompatible: other, wakafy } = d.ai; const results = d.results || {};
    const side = (key, configured) => html`${d.ai.active === key ? tag('En uso', 'ok') : html`<button class="btn small" data-act="use" data-key="${key}">Usar este</button>`}${!configured && tag('Sin clave', 'warn')}<button class="btn small" data-act="test" data-key="${key}">Probar</button>`;
    const result = key => results[key] && html`<p class="notice ${results[key].ok ? 'ok' : 'bad'}">${results[key].detail} <small>${ms(results[key].latencyMs)}</small></p>`;
    return html`<div class="grid">
      ${card('Groq', html`<form class="stack" data-submit="save">${secret('groqApiKey', 'Clave', groq.apiKeyConfigured)}
        ${d.models ? field({ name: 'groqModel', label: 'Modelo', value: groq.model, options: [...new Set([groq.model, ...d.models])].filter(Boolean) }) : field({ name: 'groqModel', label: 'Modelo', value: groq.model })}
        <button class="btn small" type="button" data-act="models">Ver modelos disponibles</button>
        ${field({ name: 'groqFallbackModels', label: 'Modelos de respaldo', value: d.behavior.groqFallbackModels.trim(), hint: 'Separados por comas. Se usan si el principal falla.' })}
        ${field({ name: 'groqBaseUrl', label: 'Dirección', type: 'url', value: groq.baseUrl })}<button class="btn primary">Guardar</button>${result('groq')}</form>`, { cls: 'c4', side: side('groq', groq.apiKeyConfigured) })}
      ${card('Compatible con OpenAI', html`<form class="stack" data-submit="save">${secret('openaiApiKey', 'Clave', other.apiKeyConfigured)}${field({ name: 'openaiModel', label: 'Modelo', value: other.model })}${field({ name: 'openaiBaseUrl', label: 'Dirección', type: 'url', value: other.baseUrl })}<button class="btn primary">Guardar</button>${result('openai-compatible')}</form>`, { cls: 'c4', side: side('openai-compatible', other.apiKeyConfigured) })}
      ${card('Wakafy', html`<form class="stack" data-submit="save">${secret('wakafyApiKey', 'Clave', wakafy.apiKeyConfigured)}${field({ name: 'wakafyAiModel', label: 'Modelo', value: wakafy.aiModel })}${field({ name: 'wakafyAiPath', label: 'Ruta de IA', value: wakafy.aiPath })}${field({ name: 'wakafyBaseUrl', label: 'Dirección', type: 'url', value: wakafy.baseUrl })}<button class="btn primary">Guardar</button>${result('wakafy')}</form>`, { cls: 'c4', side: side('wakafy', wakafy.apiKeyConfigured), text: 'También entrega las descargas de música y redes.' })}
      ${card('Herramientas del equipo', html`${results.tools ? html`<div class="list tight">${Object.entries(results.tools).map(([name, tool]) => html`<div><span class="led ${tool.available ? 'ok' : 'bad'}"></span><span class="grow"><b>${name}</b><br><small class="wrap">${tool.version || 'No está instalada'}</small></span></div>`)}</div>` : html`<p class="soft">Comprueba si FFmpeg, yt-dlp e Instaloader funcionan en este equipo.</p>`}<div class="row end"><button class="btn small" data-act="tools">Comprobar</button></div>`, { cls: 'c6' })}
      ${card('Mejora de imágenes', html`<p class="soft">Usa iLoveIMG, sin clave.</p>${result('iloveimg')}<div class="row end"><button class="btn small" data-act="test" data-key="iloveimg">Probar</button></div>`, { cls: 'c6' })}</div>`;
  },
  actions: {
    async save({ values, data, reload }) { await patch('/api/providers', values); const { results, models } = data; await reload(); Object.assign(data, { results, models }); return 'Guardado. Ya está en uso.'; },
    async use({ key, reload }) { await patch('/api/providers', { aiProvider: key }); await reload(); return `La IA usa ${key}`; },
    async test({ key, data, repaint }) { const result = await post('/api/providers/test', { provider: key }).catch(error => ({ ok: false, detail: error.message, latencyMs: 0 })); data.results = { ...data.results, [key]: result }; if (!repaint()) return result.detail; },
    async tools({ data, repaint }) { const { tools } = await post('/api/providers/test', { provider: 'media-tools' }); data.results = { ...data.results, tools }; repaint(); },
    async models({ data, repaint }) { data.models = (await api('/api/providers/groq/models')).models; repaint(); return `${plural(data.models.length, 'modelo')} disponibles`; },
  },
};

export const views = { comandos, modulos, descargas, ia, proveedores };
