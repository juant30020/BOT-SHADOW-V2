// Sistema: rendimiento, logs, datos, respaldos, diagnósticos, seguridad y configuración.
import { $, ago, api, ask, bytes, card, confirm, empty, field, html, lineChart, ms, num, passwordField, patch, plural, post, qr, raw, span, table, tag, toast, toggle, when } from './ui.js';

const percent = value => `${Math.round(Number(value) || 0)}%`;
const meter = (label, value, text, warn = 85) => html`<div class="bars"><div><span>${label}</span><span class="num">${text}</span><progress class="${value >= warn ? 'warn' : ''}" max="100" value="${value}" aria-label="${label}"></progress></div></div>`;

const rendimiento = {
  title: 'Rendimiento', subtitle: 'Medido en este equipo, sin estimaciones',
  load: () => api('/api/telemetry?kind=command'),
  render({ data: { snapshot: s, metrics, alerts, usage, history }, live }) {
    const points = live.history.length ? live.history : history; const m = metrics.summary;
    const active = alerts.filter(item => item.status === 'active');
    return html`${active.length > 0 && card(plural(active.length, 'alerta activa', 'alertas activas'), html`<div class="list tight">${active.map(item => html`<div><span class="led warn"></span><span class="grow">${item.message}<br><small>${ago(item.created_at)}</small></span><button class="btn small" data-act="ack" data-key="${item.id}">Entendido</button></div>`)}</div>`)}
      <div class="grid stretch">
      ${card('Equipo', html`<div class="stack">${meter('Procesador', s.cpu.systemPercent, `${percent(s.cpu.systemPercent)}, SHADOW ${percent(s.cpu.processPercent)}`)}${meter('Memoria', s.memory.systemUsedPercent, `${percent(s.memory.systemUsedPercent)} de ${bytes(s.memory.systemTotalBytes)}`)}${s.disk.available && meter('Disco', s.disk.usedPercent, `${bytes(s.disk.freeBytes)} libres`)}</div>`, { cls: 'c4' })}
      ${card('Rapidez de los comandos', html`<dl class="facts"><div><dt>Lo normal (p50)</dt><dd>${m.count ? ms(m.p50Ms) : 'Sin datos'}</dd></div><div><dt>Casi todos (p95)</dt><dd>${m.count ? ms(m.p95Ms) : 'Sin datos'}</dd></div><div><dt>Fallaron</dt><dd>${m.count ? percent((m.errorCount / m.count) * 100) : 'Sin datos'}</dd></div></dl>`, { cls: 'c4', text: `Últimos ${num(m.count)} comandos` })}
      ${card('Proceso', html`<dl class="kv"><dt>Encendido hace</dt><dd>${span(s.uptimeSec)}</dd><dt>Memoria de SHADOW</dt><dd>${bytes(s.memory.rssBytes)}</dd><dt>Espera interna p95</dt><dd>${ms(s.eventLoop.lagP95Ms)}</dd><dt>En espera</dt><dd>${num(s.queuePending)}</dd><dt>Reconexiones</dt><dd>${num(s.totals.reconnects)}</dd></dl>`, { cls: 'c4' })}
      ${card('Uso del equipo', lineChart({ points, max: 100, fmt: percent, series: [{ key: 'cpu', label: 'Procesador', cls: 'k1' }, { key: 'process', label: 'SHADOW', cls: 'k2' }, { key: 'ram', label: 'Memoria', cls: 'k3' }] }), { cls: 'c6' })}
      ${card('Memoria de SHADOW', lineChart({ points: points.map(point => point), fmt: bytes, series: [{ key: 'rss', label: 'Memoria', cls: 'k1' }] }), { cls: 'c6' })}
      ${card('Espera interna p95', lineChart({ points, fmt: ms, short: true, series: [{ key: 'lag', label: 'Espera', cls: 'k1' }] }), { cls: 'c6', text: 'Cuánto tarda SHADOW en atender algo nuevo. Menos es mejor.' })}
      ${card('Operaciones en espera', lineChart({ points, short: true, series: [{ key: 'queue', label: 'En espera', cls: 'k1' }] }), { cls: 'c6', text: 'Envíos, conversiones de video y descargas en cola.' })}</div>
      ${card('Por comando, 14 días', table(['Comando', 'Veces', 'Promedio', 'Fallos'], usage.topCommands.map(item => [html`<b>${item.name}</b>`, num(item.total), ms(item.avg_ms), num(item.failed)]), 'Todavía no hay comandos registrados'), { flush: true })}`;
  },
  actions: { async ack({ key, reload }) { await post(`/api/alerts/${key}/ack`); await reload(); return 'Alerta marcada'; } },
};

const LEVELS = { error: 'Error', warn: 'Aviso', info: 'Info', debug: 'Detalle' };
const logs = {
  title: 'Logs', subtitle: 'Errores agrupados y registro en orden',
  async load(params) {
    const query = new URLSearchParams({ limit: 200, level: params.get('nivel') || '', search: params.get('q') || '' });
    const [recent, errors, system] = await Promise.all([api(`/api/logs/recent?${query}`), api('/api/errors?status=open&limit=30'), api('/api/system')]);
    return { recent, errors, system };
  },
  render({ data: { recent, errors, system }, params }) {
    return html`${card(errors.total ? plural(errors.total, 'problema abierto', 'problemas abiertos') : 'Sin problemas abiertos', errors.items.length ? html`<div class="list">${errors.items.map(item => html`<div><span class="led ${item.level === 'error' ? 'bad' : 'warn'}"></span><div class="grow"><b class="wrap">${item.message.slice(0, 300)}</b><br><small>${item.module}, ${plural(item.count, 'vez', 'veces')}, última ${ago(item.last_seen_at)}</small>${item.stack && html`<details><summary>Detalle técnico</summary><pre>${item.stack}</pre></details>`}</div><button class="btn small" data-act="solve" data-key="${item.id}">Resuelto</button></div>`)}</div>` : empty('Todo en orden', 'Si un problema resuelto vuelve a ocurrir, reaparece aquí.'), { flush: true, side: errors.total > 0 && html`<button class="btn small" data-act="solveAll">Marcar los visibles</button>` })}
      ${card('Registro', html`<form class="filters" data-submit="find"><input name="q" type="search" value="${params.get('q') || ''}" placeholder="Buscar texto" aria-label="Buscar texto"><select name="nivel" aria-label="Nivel"><option value="">Todos los niveles</option>${Object.entries(LEVELS).map(([key, text]) => html`<option value="${key}" ${raw(params.get('nivel') === key ? 'selected' : '')}>${text}</option>`)}</select><button class="btn">Filtrar</button></form>
        ${recent.items.length ? html`<div class="log" tabindex="0" aria-label="Registro">${recent.items.map(item => html`<div><time>${item.timestamp}</time><span class="${item.level}">${LEVELS[item.level] || item.level}</span><p>${item.message}</p></div>`)}</div>` : empty('Nada con ese filtro')}`, { text: `Los más nuevos primero. Las claves se ocultan. Los registros ocupan ${bytes(system.logsBytes)} y rotan solos.`, side: html`<button class="btn small" data-act="download">Descargar informe</button>` })}`;
  },
  actions: {
    find: ({ values, go }) => go('logs', values),
    async solve({ key, reload }) { await patch(`/api/errors/${key}`, { status: 'resolved' }); await reload(); return 'Marcado como resuelto'; },
    async solveAll({ data, reload }) { if (!await confirm('¿Marcar como resueltos?', `${data.errors.items.length} problemas. Si alguno se repite, vuelve a abrirse.`, 'Marcar', false)) return; for (const item of data.errors.items) await patch(`/api/errors/${item.id}`, { status: 'resolved' }); await reload(); return 'Hecho'; },
    async download() { save('shadow-errores.json', await api('/api/errors/export')); },
  },
};

function save(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const datos = {
  title: 'Bases de datos', subtitle: 'Dónde guarda SHADOW cada cosa', load: () => api('/api/databases'),
  render({ data: { items, saving, check } }) {
    return html`<div class="grid">${card(saving.failing ? 'Hay datos sin poder guardar' : 'Guardado al día', html`<dl class="facts"><div><dt>Guardados desde el arranque</dt><dd>${num(saving.writes)}</dd></div><div><dt>Último tardó</dt><dd>${ms(saving.lastWriteMs)}</dd></div><div><dt>Fallos</dt><dd>${num(saving.failures)}</dd></div><div><dt>Recuperadas de una copia</dt><dd>${num(saving.recovered)}</dd></div></dl>${saving.lastError && html`<p class="notice warn">Último fallo, ${ago(saving.lastErrorAt)}: ${saving.lastError}</p>`}`)}</div>
      ${card(plural(items.length, 'archivo'), html`${table(['Contenido', 'Tamaño', 'Guardado', 'Copia automática', 'Estado'], items.map(item => {
        const result = check?.results.find(entry => entry.id === item.id);
        return [html`<div><b>${item.label}</b>${item.group && html`<br><small>Grupo</small>`}${result?.tables.length > 0 && html`<details><summary>${plural(result.tables.length, 'tabla')}</summary><small>${result.tables.map(entry => `${entry.name}: ${num(entry.rows)}`).join(' · ')}</small></details>`}</div>`, bytes(item.bytes), ago(item.savedAt), item.backupAt ? ago(item.backupAt) : 'Todavía no', result ? (result.ok ? tag('Sana', 'ok') : tag(`Dañada: ${result.detail}`, 'bad')) : tag('Sin comprobar')];
      }))}`, { flush: true, side: html`<button class="btn small primary" data-act="verify">Comprobar todas</button>`, text: 'La comprobación lee una copia en memoria y nunca cambia los archivos.' })}`;
  },
  actions: { async verify({ data, repaint }) { data.check = await post('/api/databases/verify'); repaint(); if (!data.check.ok) throw new Error('Hay bases dañadas. Usa un respaldo.'); return `${plural(data.check.results.length, 'base sana', 'bases sanas')}`; } },
};

const respaldos = {
  title: 'Respaldos', subtitle: 'Copias verificadas archivo por archivo', load: () => api('/api/backups'),
  render({ data: { items, auto, keep } }) {
    return html`<div class="grid">${card('Copia ahora', html`<p class="soft">Incluye la sesión de WhatsApp, la configuración, las claves y todas las bases. Se queda en la carpeta <code>backups</code> de este equipo: no la compartas.</p><div class="row end"><button class="btn primary" data-act="create">Crear respaldo</button></div>`, { cls: 'c6' })}
      ${card('Copia diaria', html`${toggle({ act: 'auto', label: 'Crear una cada día', on: auto })}${html`<div class="field"><label for="keep">Cuántas conservar</label><select id="keep" data-change="keep">${[3, 5, 7, 14, 30].map(value => html`<option ${raw(value === keep ? 'selected' : '')}>${value}</option>`)}</select></div>`}`, { cls: 'c6' })}</div>
      ${card(plural(items.length, 'respaldo'), table(['Fecha', 'Tipo', 'Archivos', 'Tamaño', ''], items.map(item => [html`<b>${item.createdAt ? when(item.createdAt) : item.name}</b>`, { manual: 'Manual', auto: 'Diario', previo: 'Antes de restaurar' }[item.reason] || 'Dañado', num(item.files), bytes(item.bytes), html`<span class="row end"><button class="btn small" data-act="verify" data-key="${item.name}">Verificar</button><button class="btn small" data-act="restore" data-key="${item.name}">Restaurar</button><button class="btn small danger" data-act="remove" data-key="${item.name}">Borrar</button></span>`]), 'Todavía no hay respaldos'), { flush: true })}`;
  },
  actions: {
    async create({ reload }) { const made = await post('/api/backups'); await reload(); return `Respaldo verificado: ${plural(made.files, 'archivo')}, ${bytes(made.bytes)}`; },
    async verify({ key }) { const result = await post('/api/backups/verify', { name: key }); if (!result.ok) throw new Error(`Hay ${plural(result.bad.length, 'archivo dañado', 'archivos dañados')}.`); return `${plural(result.files, 'archivo')} sin daños`; },
    async restore({ key }) { await ask({ title: 'Restaurar este respaldo', text: 'SHADOW debe estar detenido para reemplazar sus datos sin mezclarlos. Abre SHADOW-MENU.bat en el equipo y elige Restaurar un respaldo, o ejecuta este comando:', content: html`<pre>node scripts/shadow-cli.js restore ${key}</pre><p>Antes de reemplazar nada se guarda una copia de los datos actuales.</p>`, ok: 'Entendido', cancel: '' }); },
    async remove({ key, reload }) { if (!await confirm('¿Borrar este respaldo?', 'No se puede deshacer.', 'Borrar')) return; await post('/api/backups/delete', { name: key }); await reload(); return 'Respaldo borrado'; },
    async auto({ values }) { await patch('/api/settings', { autoBackup: values }); return 'Guardado'; },
    async keep({ values }) { await patch('/api/settings', { backupKeep: Number(values) }); return 'Guardado'; },
  },
};

const diagnosticos = {
  title: 'Diagnósticos', subtitle: 'Qué está mal y cómo se arregla',
  load: async () => { const [found, system] = await Promise.all([api('/api/diagnostics'), api('/api/system')]); return { ...found, system }; },
  render({ data: { findings, system, checks } }) {
    const real = findings.filter(item => item.severity !== 'info');
    return html`${card(real.length ? plural(real.length, 'asunto', 'asuntos') + ' por revisar' : 'No se encontraron fallos', findings.length ? html`<div class="list">${findings.map(item => html`<div><span class="led ${{ error: 'bad', warning: 'warn' }[item.severity] || ''}"></span><div class="grow"><b>${item.title}</b><p class="soft wrap">${item.suggestion}</p></div></div>`)}</div>` : empty('SHADOW está sano', 'Módulos, guardado, disco, IA y herramientas responden bien.'), { flush: true })}
      <div class="grid">${card('Prueba completa', html`<p class="soft">Comprueba las bases, las herramientas y la conexión con cada proveedor de IA. No envía mensajes.</p>${checks && html`<div class="list tight">${checks.map(item => html`<div><span class="led ${item.ok ? 'ok' : 'bad'}"></span><span class="grow"><b>${item.name}</b><br><small class="wrap">${item.detail}</small></span></div>`)}</div>`}<div class="row end"><button class="btn primary" data-act="full">Probar todo</button></div>`, { cls: 'c7' })}
      ${card('Este equipo', html`<dl class="kv"><dt>Sistema</dt><dd>${system.platform} ${system.arch}</dd><dt>Node.js</dt><dd>${system.node}</dd><dt>Proceso</dt><dd>${system.pid}</dd><dt>Personas conocidas</dt><dd>${num(system.identities.people)}</dd><dt>Con nombre</dt><dd>${num(system.identities.named)}</dd><dt>Teléfono y LID unidos</dt><dd>${num(system.identities.linked)}</dd></dl>`, { cls: 'c5' })}</div>`;
  },
  actions: {
    async full({ data, repaint }) {
      const { ai } = await api('/api/providers');
      const attempt = async (name, work) => { try { return { name, ...await work() }; } catch (error) { return { name, ok: false, detail: error.message }; } };
      data.checks = await Promise.all([
        attempt('Bases de datos', async () => { const result = await post('/api/databases/verify'); return { ok: result.ok, detail: result.ok ? `${result.results.length} sanas` : result.results.filter(item => !item.ok).map(item => item.label).join(', ') }; }),
        attempt('Herramientas', async () => { const { tools } = await post('/api/providers/test', { provider: 'media-tools' }); const missing = Object.entries(tools).filter(([, tool]) => !tool.available).map(([name]) => name); return { ok: !missing.length, detail: missing.length ? `Faltan: ${missing.join(', ')}` : 'FFmpeg, FFprobe, yt-dlp e Instaloader funcionan' }; }),
        // Un proveedor sin clave no es un fallo: solo se prueban los que están en uso.
        ...[['Groq', 'groq', ai.groq], ['Wakafy', 'wakafy', ai.wakafy], ['Compatible con OpenAI', 'openai-compatible', ai.openaiCompatible]].filter(item => item[2].apiKeyConfigured).map(([name, provider]) => attempt(name, () => post('/api/providers/test', { provider }))),
      ]);
      repaint();
    },
  },
};

const TUNNEL = { off: ['Apagado', ''], starting: ['Abriendo', 'warn'], online: ['Activo', 'ok'], error: ['Con problemas', 'bad'] };
const ACTIONS = { login_success: 'Entrada', login_failed: 'Intento fallido', logout: 'Salida', password_updated: 'Contraseña cambiada', tunnel_start: 'Acceso remoto encendido', lan_closed: 'Red local cerrada por no ir cifrada', tunnel_stop: 'Acceso remoto apagado', totp_enabled: 'Verificación en dos pasos activada', totp_disabled: 'Verificación en dos pasos quitada', backup_create: 'Respaldo creado', update_providers: 'Proveedores cambiados', session_revoke: 'Sesión cerrada a distancia' };
const device = text => (/iPhone|iPad/.test(text) ? 'iPhone o iPad' : /Android/.test(text) ? 'Android' : /Windows/.test(text) ? 'Windows' : /Mac/.test(text) ? 'Mac' : /Linux/.test(text) ? 'Linux' : 'Dispositivo desconocido');

const seguridad = {
  title: 'Seguridad', subtitle: 'Accesos, contraseña y uso fuera de casa',
  load: async () => { const [security, tunnel, audit] = await Promise.all([api('/api/security'), api('/api/tunnel'), api('/api/audit?limit=60')]); return { ...security, tunnel, audit: audit.items }; },
  render({ data: { sessions, totp, tunnel, lan, failedLogins, audit } }) {
    const [text, kind] = TUNNEL[tunnel.phase];
    return html`
      ${card('Entrar desde cualquier lugar', html`<div class="grid"><div class="c7 stack">
          <p class="soft">Cloudflare crea una dirección segura para abrir este panel desde el teléfono, sin tocar el router. ${tunnel.tokenConfigured ? 'Usas tu túnel con dirección fija.' : 'La dirección temporal cambia cada vez que se enciende, y SHADOW te la manda por WhatsApp.'}</p>
          ${tunnel.url && html`<p class="notice ok wrap"><a href="${tunnel.url}" target="_blank" rel="noopener noreferrer"><b>${tunnel.url}</b></a></p>`}
          ${tunnel.error && html`<p class="notice bad wrap">${tunnel.error}</p>`}
          ${tunnel.installed === false && html`<div><p class="soft">Falta el programa de Cloudflare. Instálalo una vez en el equipo y vuelve aquí:</p><pre>winget install --id Cloudflare.cloudflared</pre></div>`}
          ${tunnel.installed && tunnel.blocker && html`<p class="notice warn">${tunnel.blocker}</p>`}
          <div class="row">${tunnel.enabled || tunnel.active ? html`<button class="btn danger" data-act="tunnelOff">Apagar acceso remoto</button>` : html`<button class="btn primary" data-act="tunnelOn" ${raw(tunnel.installed && !tunnel.blocker ? '' : 'disabled')}>Encender acceso remoto</button>`}<button class="btn" data-act="tunnelSet">Usar una dirección fija</button></div>
        </div><div class="c5">${tunnel.url ? qrLink(tunnel) : html`<dl class="kv"><dt>Programa</dt><dd>${tunnel.version ? `cloudflared ${tunnel.version}` : 'No instalado'}</dd><dt>Dos pasos</dt><dd>${totp.enabled ? 'Activada' : 'Recomendada'}</dd><dt>Red local</dt><dd>${lan.enabled ? 'Abierta' : 'Cerrada'}</dd></dl>`}</div></div>`, { side: tag(text, kind) })}
      <div class="grid">
        ${card('Verificación en dos pasos', html`<p class="soft">${totp.enabled ? `Al entrar se pide un código de tu teléfono. Quedan ${plural(totp.recoveryLeft, 'código')} de recuperación.` : 'Aunque alguien sepa tu contraseña, no entra sin un código de tu teléfono.'}</p><div class="row end">${totp.enabled ? html`<button class="btn danger" data-act="totpOff">Quitar</button>` : html`<button class="btn primary" data-act="totpOn">Activar</button>`}</div>`, { cls: 'c6', side: totp.enabled ? tag('Activada', 'ok') : tag('Sin activar', 'warn') })}
        ${card('Contraseña', html`<form class="stack" data-submit="password">${field({ name: 'currentPassword', label: 'Actual', type: 'password', required: true, autocomplete: 'current-password' })}${field({ name: 'newPassword', label: 'Nueva', type: 'password', required: true, minlength: 10, maxlength: 128, autocomplete: 'new-password', hint: 'Mínimo 10 caracteres. Al cambiarla se cierran todas las sesiones.' })}<button class="btn">Cambiar contraseña</button></form>`, { cls: 'c6' })}
        ${card('Red local', lan.encrypted
          ? html`${toggle({ act: 'lan', label: 'Permitir otros dispositivos de esta red', hint: 'La conexión va cifrada y pide contraseña', on: lan.enabled })}${lan.addresses.map(item => html`<p><a href="${item.url}">${item.url}</a></p>`)}`
          : html`<p class="soft">El panel solo responde en este equipo. Ningún otro dispositivo de tu Wi-Fi puede abrirlo. Para entrar desde el teléfono usa el acceso remoto, que va cifrado.</p>`, { cls: 'c6', side: lan.enabled ? tag('Abierta y cifrada', 'warn') : tag('Cerrada', 'ok'), text: lan.encrypted ? 'El cambio se aplica al reiniciar SHADOW.' : undefined })}
        ${card('Sesiones abiertas', html`<div class="list tight">${sessions.map(item => html`<div><div class="grow"><b>${device(item.device)}</b> ${item.current && tag('Esta', 'ok')}<br><small>${item.ip}, activa ${ago(item.lastSeenAt)}</small></div>${!item.current && html`<button class="btn small danger" data-act="kick" data-key="${item.id}">Cerrar</button>`}</div>`)}</div>`, { cls: 'c6' })}
        ${failedLogins.length > 0 && card('Últimos intentos fallidos', table(['Desde', 'Cuándo'], failedLogins.map(item => [item.ip, when(item.at)])), { cls: 'c6', flush: true })}
      </div>
      ${card('Registro de cambios', table(['Qué', 'Sobre', 'Desde', 'Cuándo'], audit.map(item => [ACTIONS[item.action] || item.action.replaceAll('_', ' '), html`<span class="wrap">${item.target || ''}</span>`, item.ip || 'Este equipo', when(item.created_at)])), { flush: true })}`;
  },
  live(type, value, { reload }) { if (type === 'operation' && value.kind === 'tunnel') reload(); },
  actions: {
    async tunnelOn({ reload }) {
      const values = await ask({ title: '¿Publicar el panel en internet?', text: 'Cualquiera con la dirección verá la pantalla de entrada. Solo tú podrás pasar con tu contraseña. Queda encendido hasta que lo apagues, también después de reiniciar.', fields: [passwordField], ok: 'Encender' });
      if (!values) return; await post('/api/tunnel/start', values); await reload(); return 'Abriendo el acceso remoto';
    },
    async tunnelOff({ reload }) { await post('/api/tunnel/stop'); await reload(); return 'Acceso remoto apagado'; },
    async tunnelSet({ reload }) {
      const values = await ask({ title: 'Dirección fija', text: 'En el panel de Cloudflare, entra a Zero Trust, Redes, Túneles. Crea uno, apúntalo a este equipo y copia su token.', fields: [{ name: 'tunnelToken', label: 'Token del túnel', type: 'password', autocomplete: 'off' }, { name: 'publicUrl', label: 'Dirección pública', type: 'url', placeholder: 'https://shadow.tudominio.com' }, passwordField], ok: 'Guardar' });
      if (!values) return; await api('/api/tunnel', { method: 'PUT', body: values }); await reload(); return 'Guardado. Apaga y enciende el acceso remoto para usarlo.';
    },
    async totpOn({ reload }) {
      const first = await ask({ title: 'Activar la verificación en dos pasos', fields: [passwordField], ok: 'Seguir' }); if (!first) return;
      const setup = await post('/api/security/2fa/begin', first);
      const second = await ask({ title: 'Escanea con tu aplicación', text: 'Sirve Google Authenticator, Aegis, Microsoft Authenticator o 1Password. Después escribe el código que aparece.', content: html`${qr(setup.qr)}<details><summary>No puedo escanear</summary><pre>${setup.manual}</pre></details>`, fields: [{ name: 'code', label: 'Código de 6 cifras', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: 7 }], ok: 'Activar' });
      if (!second) return;
      const { recovery } = await post('/api/security/2fa/confirm', second);
      await ask({ title: 'Guarda estos códigos', text: 'Cada uno sirve una sola vez si pierdes el teléfono. No se vuelven a mostrar.', content: html`<pre class="codes">${recovery.map(code => html`<span>${code}</span>`)}</pre>`, ok: 'Ya los guardé', cancel: '' });
      await reload(); return 'Verificación en dos pasos activada';
    },
    async totpOff({ reload }) { const values = await ask({ title: '¿Quitar la verificación en dos pasos?', text: 'Para entrar bastará la contraseña.', fields: [passwordField], ok: 'Quitar', danger: true }); if (!values) return; await post('/api/security/2fa/disable', values); await reload(); return 'Verificación en dos pasos quitada'; },
    async password({ values }) { const result = await post('/api/auth/password', values); setTimeout(() => location.reload(), 1200); return result.message; },
    async lan({ values, element }) { if (values && !await confirm('¿Abrir el panel a tu red?', 'Cualquier dispositivo de tu red verá la pantalla de entrada.', 'Abrir')) { element.checked = false; return; } await patch('/api/settings', { lanEnabled: values }); return 'Guardado. Reinicia SHADOW para aplicarlo.'; },
    async kick({ key, reload }) { await post('/api/security/session/revoke', { id: key }); await reload(); return 'Sesión cerrada'; },
  },
};
const qrLink = tunnel => (tunnel.qr ? html`${qr(tunnel.qr)}<small>Escanéalo con la cámara del teléfono</small>` : '');

const configuracion = {
  title: 'Configuración general', subtitle: 'Cómo se comporta SHADOW', load: () => api('/api/settings'),
  render({ data: { panel, bot } }) {
    const s = bot.settings; const a = panel.alerts;
    const number = (name, label, value, min, max, hint) => field({ name, label, type: 'number', value, min, max, hint, step: name === 'tempMaxAgeHours' ? 0.5 : 1 });
    return html`<div class="grid">
      ${card('El bot', html`<form class="stack" data-submit="bot"><div class="fields">${field({ name: 'name', label: 'Nombre', value: bot.identity.name, maxlength: 30 })}${field({ name: 'alterEgo', label: 'Nombre del juego', value: bot.identity.alterEgo, maxlength: 30 })}${field({ name: 'prefix', label: 'Prefijo de los comandos', value: bot.prefix, maxlength: 4, required: true, hint: 'De 1 a 4 signos, como # o !' })}${field({ name: 'stickerSeconds', label: 'Duración de stickers (segundos)', type: 'number', min: 5, max: 30, value: s.stickerSeconds })}${field({ name: 'packName', label: 'Nombre del paquete de stickers', value: s.packName || '', maxlength: 60 })}${field({ name: 'packAuthor', label: 'Autor de los stickers', value: s.packAuthor || '', maxlength: 60 })}</div><button class="btn primary">Guardar</button></form>`, { cls: 'c7', text: bot.identity.ownerConfigured ? 'El propietario se cambia solo desde el equipo, para que nadie pueda quitarte el control desde el panel.' : 'Falta configurar el propietario: ejecuta el menú en el equipo.' })}
      ${card('Uso', html`${toggle({ act: 'set', key: 'groups', label: 'Responder en grupos', on: s.groups })}${toggle({ act: 'set', key: 'private', label: 'Responder en privado', on: s.private })}${toggle({ act: 'set', key: 'rateLimit', label: 'Frenar a quien abusa', hint: 'Limita los comandos seguidos de una misma persona', on: s.rateLimit })}${toggle({ act: 'set', key: 'longForAll', label: 'Stickers largos para todos', hint: 'Si no, solo el propietario pasa de 12 segundos', on: s.longForAll })}`, { cls: 'c5' })}
      ${card('Cuándo avisar', html`<form class="stack" data-submit="alerts"><div class="fields">${number('cpuPercent', 'Procesador (%)', a.cpuPercent, 10, 100)}${number('ramPercent', 'Memoria del equipo (%)', a.ramPercent, 10, 100)}${number('p95LatencyMs', 'Comandos lentos (ms)', a.p95LatencyMs, 100, 60000)}${number('eventLoopLagMs', 'Espera interna (ms)', a.eventLoopLagMs, 20, 5000)}${number('queueBacklog', 'Operaciones en espera', a.queueBacklog, 1, 500)}${number('repeatedErrorCount', 'Repeticiones de un error', a.repeatedErrorCount, 2, 1000)}</div><button class="btn">Guardar</button></form>`, { cls: 'c6' })}
      ${card('Cuánto se conserva', html`<form class="stack" data-submit="keep"><div class="fields">${number('errorRetentionDays', 'Errores resueltos (días)', panel.errorRetentionDays, 1, 365)}${number('perfRetentionDays', 'Mediciones (días)', panel.perfRetentionDays, 1, 365)}${number('downloadRetentionDays', 'Descargas (días)', panel.downloadRetentionDays, 1, 365)}${number('tempMaxAgeHours', 'Archivos temporales (horas)', panel.tempMaxAgeHours, 0.5, 72)}${number('port', 'Puerto del panel', panel.port, 1024, 65535, 'Se aplica al reiniciar')}</div><button class="btn">Guardar</button></form>`, { cls: 'c6' })}
      ${card('Llevar la configuración a otro equipo', html`<p class="soft">El archivo contiene ajustes, permisos y grupos. No incluye claves, contraseñas ni la sesión de WhatsApp.</p><div class="row end"><input id="import-file" type="file" accept="application/json" hidden data-change="import"><button class="btn" data-act="pickImport">Importar</button><button class="btn" data-act="export">Exportar</button></div>`)}</div>`;
  },
  actions: {
    async bot({ values, reload }) { const { prefix, ...rest } = values; await patch('/api/settings/prefix', { prefix }); await patch('/api/settings/bot', { ...rest, stickerSeconds: Number(rest.stickerSeconds) }); await reload(); return 'Guardado. Ya está en uso.'; },
    async set({ key, values }) { await patch('/api/settings/bot', { [key]: values }); return 'Guardado'; },
    async alerts({ values }) { await patch('/api/settings/alerts', values); return 'Guardado'; },
    async keep({ values }) { const body = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number(value)])); await patch('/api/settings', body); return 'Guardado'; },
    async export() { save('shadow-configuracion.json', await api('/api/config/export')); },
    pickImport: () => $('#import-file').click(),
    async import({ element, reload }) {
      const file = element.files[0]; if (!file) return;
      let bundle; try { bundle = JSON.parse(await file.text()); } catch { throw new Error('El archivo no es una configuración de SHADOW.'); }
      element.value = '';
      if (!await confirm('¿Importar esta configuración?', 'Reemplaza los ajustes actuales. Antes se guarda una copia.', 'Importar')) return;
      await post('/api/config/import', bundle); await reload(); return 'Configuración importada';
    },
  },
};

export const views = { rendimiento, logs, datos, respaldos, diagnosticos, seguridad, configuracion };
