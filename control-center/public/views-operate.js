// Centro y comunidad: dashboard, WhatsApp, usuarios y grupos, moderación, denuncias, LA PURGA.
import { $, ago, api, ask, bars, card, confirm, dayColumns, empty, face, field, html, icon, lineChart, num, passwordField, patch, plural, post, qr, raw, reactor, span, table, tag, toast, toggle, when, bytes } from './ui.js';

const q = value => encodeURIComponent(value);
const PHASE_TITLE = {
  open: 'WhatsApp conectado', qr: 'Falta vincular WhatsApp', connecting: 'Conectando con WhatsApp', reconnecting: 'Recuperando la conexión', starting: 'SHADOW está iniciando',
  logged_out: 'WhatsApp cerró la sesión', forbidden: 'WhatsApp restringió el número', conflict: 'La sesión está abierta en otro sitio', qr_expired: 'El código QR venció', stopping: 'SHADOW se está cerrando',
};
const phaseKind = phase => (phase === 'open' ? 'ok' : ['qr', 'connecting', 'reconnecting', 'starting', 'stopping'].includes(phase) ? 'warn' : 'bad');
const OPS = { ok: ['Listo', 'ok'], error: ['Falló', 'bad'], running: ['En curso', 'blue'] };

const operations = items => (items.length ? html`<div class="list">${items.slice(0, 8).map(item => {
  const [text, kind] = OPS[item.status] || [item.status, ''];
  return html`<div><div class="grow"><b class="wrap">${item.title || item.queryOrUrl || item.command || item.stage || item.kind}</b><br><small>${[item.command, item.stage, item.errorMessage].filter(Boolean).join(' · ')}</small>${item.status === 'running' && html`<progress max="100" value="${item.progress || 0}"></progress>`}</div>${tag(text, kind)}</div>`;
})}</div>` : empty('Sin actividad por ahora', 'Aquí aparece cada comando y descarga mientras ocurre.'));

const inicio = {
  title: 'Dashboard', subtitle: 'Lo que pasa ahora mismo en SHADOW',
  load: () => api('/api/dashboard'),
  render({ data, live }) {
    const { whatsapp: wa, shadow, telemetry: t } = data.status;
    const issues = data.diagnostics.filter(item => item.severity !== 'info');
    const commands = data.usage.commandsByDay.reduce((sum, day) => sum + day.total, 0);
    return html`
      <section class="card core">${reactor(phaseKind(wa.phase))}<div>
        <h2>${PHASE_TITLE[wa.phase] || 'WhatsApp desconectado'}</h2>
        <p class="lead">${wa.phase === 'open' ? `Atendiendo desde +${wa.phoneNumber || '…'} con el prefijo ${shadow.prefix}` : wa.detail}</p>
        <dl class="facts">
          <div><dt>Encendido hace</dt><dd id="d-up">${span(t.uptimeSec)}</dd></div>
          <div><dt>Mensajes recibidos</dt><dd id="d-msg">${num(t.totals?.messages)}</dd></div>
          <div><dt>Comandos ejecutados</dt><dd id="d-cmd">${num(t.totals?.commands)}</dd></div>
          <div><dt>En espera</dt><dd id="d-queue">${num(t.queuePending)}</dd></div>
          <div><dt>Memoria de SHADOW</dt><dd id="d-ram">${bytes(t.memory?.rssBytes)}</dd></div>
        </dl>
        ${wa.phase !== 'open' && html`<p class="row"><a class="btn primary" href="#/whatsapp">Ver la conexión</a></p>`}
      </div></section>
      ${issues.length > 0 && card(plural(issues.length, 'asunto', 'asuntos') + ' por revisar', html`<div class="list tight">${issues.slice(0, 4).map(item => html`<div><span class="led ${item.severity === 'error' ? 'bad' : 'warn'}"></span><div class="grow"><b>${item.title}</b><br><small>${item.suggestion}</small></div></div>`)}</div>`, { side: html`<a href="#/diagnosticos">Ver diagnósticos</a>` })}
      <div class="grid stretch">
        ${card('Mensajes y comandos por minuto', lineChart({ points: live.history, series: [{ key: 'messages', label: 'Mensajes', cls: 'k1' }, { key: 'commands', label: 'Comandos', cls: 'k2' }] }), { cls: 'c7' })}
        ${card('En este momento', html`<div id="d-ops">${operations(live.operations)}</div>`, { cls: 'c5', flush: true })}
        ${card('Comandos por día', dayColumns(data.usage.commandsByDay, { value: day => day.total, label: 'Comandos por día', none: 'Todavía no hay comandos registrados' }), { cls: 'c4', text: `${plural(commands, 'comando')} en 14 días` })}
        ${card('Comandos más usados', bars(data.usage.topCommands.slice(0, 6).map(item => ({ label: item.name, value: item.total, note: item.failed ? `${item.failed} con fallo` : '' }))), { cls: 'c4' })}
        ${card('Grupos más activos', bars(data.usage.topGroups.slice(0, 6).map(item => ({ label: item.name, value: item.total }))), { cls: 'c4' })}
      </div>`;
  },
  live(type, value, { live }) {
    if (type === 'telemetry') {
      const set = (id, text) => { const node = $(id); if (node) node.textContent = text; };
      set('#d-up', span(value.uptimeSec)); set('#d-msg', num(value.totals.messages)); set('#d-cmd', num(value.totals.commands)); set('#d-queue', num(value.queuePending)); set('#d-ram', bytes(value.memory.rssBytes));
    }
    if (type === 'operation' && $('#d-ops')) $('#d-ops').innerHTML = operations(live.operations);
  },
  reloadOn: ['connection'],
};

const whatsapp = {
  title: 'WhatsApp y conexiones', subtitle: 'Vinculación, reconexión y encendido',
  load: () => api('/api/whatsapp'),
  render({ data: { connection: c, qr: code } }) {
    return html`
      <section class="card core">${code ? qr(code) : reactor(phaseKind(c.phase))}<div>
        <h2>${PHASE_TITLE[c.phase] || 'WhatsApp desconectado'}</h2>
        <p class="lead">${code ? 'En tu teléfono abre WhatsApp, entra a Dispositivos vinculados, toca Vincular un dispositivo y escanea este código. Se renueva solo.' : c.detail}</p>
        <dl class="facts">
          <div><dt>Número</dt><dd>${c.phoneNumber ? `+${c.phoneNumber}` : 'Sin vincular'}</dd></div>
          <div><dt>${c.phase === 'open' ? 'Conectado hace' : 'En este estado hace'}</dt><dd>${span((Date.now() - (c.since || Date.now())) / 1000)}</dd></div>
          <div><dt>Reconexiones</dt><dd>${num(c.reconnects)}</dd></div>
          ${c.nextRetryAt && html`<div><dt>Próximo intento</dt><dd>${when(c.nextRetryAt)}</dd></div>`}
          ${c.code && html`<div><dt>Último código</dt><dd>${c.code}</dd></div>`}
        </dl>
        <div class="row">
          ${c.phase !== 'open' && !['logged_out', 'forbidden', 'qr'].includes(c.phase) && html`<button class="btn primary" data-act="reconnect">Reconectar ahora</button>`}
          ${c.phase === 'qr' && html`<button class="btn" data-act="pair">Vincular con un código de 8 letras</button>`}
          ${c.phase === 'qr_expired' && html`<button class="btn primary" data-act="reconnect">Generar otro QR</button>`}
        </div>
      </div></section>
      <div class="grid">
        ${card('Vincular otro número', html`<p class="soft">Guarda la sesión actual en respaldos, la aparta y muestra un QR nuevo. El bot no responde hasta que lo escanees.</p><div class="row end"><button class="btn danger" data-act="relink">Vincular de nuevo</button></div>`, { cls: 'c6' })}
        ${card('Encendido', html`<p class="soft">Reiniciar tarda unos segundos y conserva la sesión. Si detienes SHADOW, este panel también se apaga y solo puedes encenderlo desde el equipo.</p><div class="row end"><button class="btn" data-act="restart">Reiniciar</button><button class="btn danger" data-act="stop">Detener</button></div>`, { cls: 'c6' })}
      </div>`;
  },
  reloadOn: ['connection'],
  actions: {
    async reconnect({ reload }) { const result = await post('/api/whatsapp/reconnect'); reload(); return result.message; },
    async pair() {
      const values = await ask({ title: 'Vincular con código', text: 'Escribe el número de WhatsApp del bot. WhatsApp mostrará en ese teléfono dónde poner el código.', fields: [{ name: 'number', label: 'Número con código de país', inputmode: 'tel', placeholder: '57 300 000 0000', required: true }], ok: 'Pedir código' });
      if (!values) return;
      const { pairing } = await post('/api/whatsapp/pair', values);
      await ask({ title: pairing, text: 'Escribe este código en el teléfono: Dispositivos vinculados, Vincular con número de teléfono.', ok: 'Hecho', cancel: '' });
    },
    async relink() {
      const values = await ask({ title: '¿Vincular WhatsApp de nuevo?', text: 'El bot dejará de responder hasta que escanees el QR nuevo.', fields: [passwordField], ok: 'Vincular de nuevo', danger: true });
      return values && (await post('/api/whatsapp/relink', values)).message;
    },
    async restart() { return await confirm('¿Reiniciar SHADOW?', 'Las tareas en curso se interrumpen. El panel vuelve en unos segundos.', 'Reiniciar', false) && (await post('/api/system/restart')).message; },
    async stop() {
      const values = await ask({ title: '¿Detener SHADOW?', text: 'El bot y este panel se apagan. Tendrás que encenderlos desde el equipo.', fields: [passwordField], ok: 'Detener', danger: true });
      return values && (await post('/api/system/stop', values)).message;
    },
  },
};

const TOOLS = {
  welcome: ['Bienvenida', 'Saluda a quien entra'], goodbye: ['Despedida', 'Avisa cuando alguien sale'], antilink: ['Antienlaces', 'Borra enlaces de invitación'], antidelete: ['Antiborrado', 'Recupera mensajes eliminados'],
  hidetag: ['Mención oculta', 'Permite #hidetag'], kick: ['Expulsar', 'Permite #kick'], add: ['Añadir', 'Permite #add'], promote: ['Dar administración', 'Permite #promote'], demote: ['Quitar administración', 'Permite #demote'],
};
export const MODULES = { downloads: 'Descargas', ai: 'Inteligencia artificial', hd: 'Mejora de imágenes', groups: 'Herramientas de grupo', stickers: 'Stickers', utilities: 'Utilidades', purga: 'LA PURGA' };
const PAGE = 40;
const tabs = (items, active, act) => html`<div class="tabs" role="tablist">${items.map(([key, text]) => html`<button role="tab" aria-selected="${key === active}" data-act="${act}" data-key="${key}">${text}</button>`)}</div>`;

const comunidad = {
  title: 'Usuarios y grupos', subtitle: 'Quién usa SHADOW y dónde',
  async load(params) {
    const see = params.get('grupo') ? 'grupo' : params.get('ver') || 'grupos';
    const jid = params.get('grupo');
    if (see === 'grupo') {
      const [list, config, members] = await Promise.all([api('/api/groups'), api(`/api/groups/${q(jid)}`), api(`/api/group-members?group=${q(jid)}`)]);
      return { see, group: list.items.find(item => item.jid === jid) || { jid, name: 'Grupo' }, config, members: members.items };
    }
    if (see === 'personas') {
      const offset = Number(params.get('desde')) || 0;
      return { see, offset, list: await api(`/api/contacts?limit=${PAGE}&offset=${offset}&sort=${params.get('orden') || 'recent'}&search=${q(params.get('q') || '')}`) };
    }
    const [groups, permissions] = await Promise.all([api('/api/groups'), api('/api/permissions')]);
    return { see, groups: groups.items, former: groups.former || [], permissions };
  },
  render({ data, params }) {
    if (data.see === 'grupo') return groupDetail(data);
    const head = tabs([['grupos', 'Grupos'], ['personas', 'Personas'], ['permisos', 'Permisos']], data.see, 'tab');
    if (data.see === 'personas') {
      const { list, offset } = data;
      return html`${head}${card(plural(list.total, 'persona'), html`
        <form class="filters" data-submit="find"><input name="q" type="search" value="${params.get('q') || ''}" placeholder="Nombre o número" aria-label="Buscar persona"><select name="orden" aria-label="Ordenar" data-change="sort">${[['recent', 'Vistas hace poco'], ['messages', 'Más mensajes'], ['name', 'Por nombre']].map(([value, text]) => html`<option value="${value}" ${raw(params.get('orden') === value ? 'selected' : '')}>${text}</option>`)}</select><button class="btn">Buscar</button></form>
        ${table(['Persona', 'Teléfono', 'Mensajes', 'Comandos', 'Grupos', 'Última vez', ''], list.items.map(item => [
          html`<span class="row">${face(item.name, item.jid)}<b>${item.name || 'Sin nombre todavía'}</b></span>`, item.phone ? `+${item.phone}` : html`<small>Oculto por WhatsApp</small>`, num(item.messageCount), num(item.commandCount), num(item.groups.length), ago(item.messageCount ? item.lastSeenAt : 0),
          html`<button class="btn small" data-act="person" data-key="${item.jid}">Permisos</button>`]), 'Nadie coincide con la búsqueda')}
        ${list.total > PAGE && html`<div class="row end"><small>${offset + 1} a ${Math.min(offset + PAGE, list.total)} de ${num(list.total)}</small><button class="btn small" data-act="page" data-key="${offset - PAGE}" ${raw(offset ? '' : 'disabled')}>Anterior</button><button class="btn small" data-act="page" data-key="${offset + PAGE}" ${raw(offset + PAGE < list.total ? '' : 'disabled')}>Siguiente</button></div>`}`,
      { text: `${num(list.named)} de ${num(list.people)} tienen nombre. WhatsApp lo entrega cuando la persona escribe; hasta entonces solo se conoce su número.` })}`;
    }
    const { groups, permissions: p } = data;
    if (data.see === 'permisos') return html`${head}<div class="grid">
      ${card('Dónde responde el bot', html`${toggle({ act: 'access', key: 'groups', label: 'Grupos', on: p.groupsEnabled })}${toggle({ act: 'access', key: 'private', label: 'Chats privados', on: p.privateEnabled })}<p class="muted">${p.allowedGroups.length ? `Solo atiende ${plural(p.allowedGroups.length, 'grupo autorizado', 'grupos autorizados')}.` : 'Atiende en todos los grupos. Al autorizar uno, deja de responder en los demás.'}</p>`, { cls: 'c6' })}
      ${card('Administradores del bot', html`<div class="list tight">${p.botAdmins.map(number => html`<div><span class="grow">+${number}</span><button class="btn small danger" data-act="removeAdmin" data-key="${number}">Quitar</button></div>`)}</div>${!p.botAdmins.length && html`<p class="muted">No hay ninguno. El propietario siempre tiene control total.</p>`}<form class="row" data-submit="addAdmin"><input class="grow" name="number" inputmode="tel" placeholder="Número con código de país" aria-label="Número" required><button class="btn">Añadir</button></form>`, { cls: 'c6', text: 'Usan módulos restringidos y herramientas de grupo. No pueden cambiar la configuración ni al propietario.' })}
      ${card('Permisos por persona', table(['Persona', 'Rol', 'Estado', ''], p.users.map(user => [user.name, { user: 'Usuario', moderator: 'Moderador', bot_admin: 'Administrador del bot' }[user.role] || user.role, user.blocked ? tag('Bloqueado', 'bad') : tag('Permitido', 'ok'), html`<button class="btn small" data-act="person" data-key="${user.userId}">Cambiar</button>`]), 'Nadie tiene permisos especiales'), { flush: true })}</div>`;
    return html`${head}${card(plural(groups.length, 'grupo'), groups.length ? html`<div class="list">${groups.map(group => html`<a class="item" href="#/comunidad?grupo=${q(group.jid)}">${face(group.name, group.jid, group.photoUrl)}<span class="grow"><b>${group.name}</b><br><small>${group.participantCount ? `${plural(group.participantCount, 'participante')}, ${plural(group.adminCount, 'administrador', 'administradores')}` : 'Conecta WhatsApp para ver a sus participantes'}</small></span>${group.role !== 'normal' && tag({ primary: 'Principal', admin: 'Administrativo', purga: 'LA PURGA' }[group.role], 'blue')}${group.blocked ? tag('Bloqueado', 'bad') : !group.botAllowed ? tag('Sin autorizar', 'warn') : tag('Activo', 'ok')}</a>`)}</div>` : empty('Sin grupos todavía', 'Aparecen cuando WhatsApp se conecta.'), { flush: true })}
      ${data.former.length > 0 && card('', html`<details><summary>${data.former.length === 1 ? 'Hay ajustes de 1 grupo donde el bot ya no está' : `Hay ajustes de ${data.former.length} grupos donde el bot ya no está`}</summary><div class="list">${data.former.map(group => html`<div><span class="grow"><b>${group.name}</b><br><small>Termina en ${group.jid.split('@')[0].slice(-4)}</small></span><button class="btn small danger" data-act="forget" data-key="${group.jid}">Quitar ajustes</button></div>`)}</div></details>`)}`;
  },
  actions: {
    tab: ({ key, go }) => go('comunidad', { ver: key }),
    async forget({ key, reload }) {
      if (!await confirm('¿Quitar los ajustes de este grupo?', 'Se borran sus permisos y herramientas. Las sanciones y denuncias guardadas se conservan. Si el bot vuelve a entrar, empezará sin autorizar.', 'Quitar')) return;
      await post('/api/group-forget', { jid: key }); await reload(); return 'Ajustes quitados';
    },
    find: ({ values, go }) => go('comunidad', { ver: 'personas', q: values.q, orden: values.orden }),
    sort: ({ values, params, go }) => go('comunidad', { ver: 'personas', q: params.get('q') || '', orden: values }),
    page: ({ key, params, go }) => go('comunidad', { ver: 'personas', q: params.get('q') || '', orden: params.get('orden') || 'recent', desde: key }),
    async access({ key, values }) { await patch('/api/permissions/access', { [key]: values }); return 'Guardado'; },
    async addAdmin({ values, reload }) { await post('/api/permissions/bot-admins', values); await reload(); return 'Administrador añadido'; },
    async removeAdmin({ key, reload }) { if (!await confirm('¿Quitar este administrador?', `+${key} dejará de administrar el bot.`, 'Quitar')) return; await api(`/api/permissions/bot-admins/${key}`, { method: 'DELETE' }); reload(); return 'Administrador quitado'; },
    async person({ key, reload }) {
      const { users } = await api('/api/permissions');
      const saved = users.find(item => item.userId === key) || { role: 'user', blocked: false, permissions: {} };
      const values = await ask({ title: 'Permisos de esta persona', fields: [
        { name: 'role', label: 'Rol', value: saved.role, options: [['user', 'Usuario'], ['moderator', 'Moderador'], ['bot_admin', 'Administrador del bot']] },
        { name: 'blocked', label: 'Acceso al bot', value: String(saved.blocked), options: [['false', 'Puede usar comandos'], ['true', 'Bloqueado: el bot lo ignora']] },
      ], ok: 'Guardar' });
      if (!values) return;
      await api(`/api/permissions/users/${q(key)}`, { method: 'PUT', body: { role: values.role, blocked: values.blocked === 'true', permissions: saved.permissions } });
      reload();
      return 'Permisos guardados';
    },
    async module({ key, values, data }) { await patch(`/api/groups/${q(data.group.jid)}`, { modules: { [key]: values } }); return 'Guardado'; },
    async tool({ key, values, data }) { await patch(`/api/groups/${q(data.group.jid)}`, { tools: { [key]: values } }); return 'Guardado'; },
    async blocked({ values, data }) { await patch(`/api/groups/${q(data.group.jid)}`, { blocked: values }); return values ? 'El bot ignora este grupo' : 'El bot atiende este grupo'; },
    async group({ values, data, reload }) {
      await patch(`/api/groups/${q(data.group.jid)}`, { prefix: values.prefix || null, rateLimit: values.rateLimit === '' ? null : values.rateLimit === 'true', providers: { ai: values.ai || null }, welcomeMessage: values.welcomeMessage || null, goodbyeMessage: values.goodbyeMessage || null });
      await patch('/api/settings/roles', { jid: data.group.jid, role: values.role });
      await reload();
      return 'Grupo guardado';
    },
    async allow({ values, data, reload }) {
      const { jid } = data.group;
      if (values) await post('/api/permissions/allowed-groups', { jid }); else await api(`/api/permissions/allowed-groups/${q(jid)}`, { method: 'DELETE' });
      reload();
      return 'Guardado';
    },
    async refreshGroup({ data, reload }) { await post(`/api/groups/${q(data.group.jid)}/refresh`); await reload(); return 'Datos del grupo actualizados'; },
    async reset({ data, reload }) { if (!await confirm('¿Volver a los valores generales?', 'Se borran los ajustes propios de este grupo.', 'Restablecer')) return; await api(`/api/groups/${q(data.group.jid)}`, { method: 'DELETE' }); await reload(); return 'Grupo restablecido'; },
  },
};

function groupDetail({ group, config, members }) {
  const { effective: e, override: o } = config;
  return html`<a href="#/comunidad">Volver a los grupos</a>
    <section class="card"><header>${face(group.name, group.jid, group.photoUrl, true)}<h2>${group.name}</h2><button class="btn small" data-act="refreshGroup">Actualizar datos</button><button class="btn small danger" data-act="reset">Restablecer</button></header>
      ${toggle({ act: 'blocked', label: 'Ignorar este grupo', hint: 'El bot no responde a nadie salvo al propietario', on: e.blocked })}
      ${toggle({ act: 'allow', label: 'Grupo autorizado', hint: 'Si autorizas alguno, SHADOW solo responde en los autorizados', on: group.allowListed })}</section>
    <div class="grid">
      ${card('Módulos', html`${['downloads', 'ai', 'hd', 'groups'].map(key => toggle({ act: 'module', key, label: MODULES[key], on: e.modules[key] }))}`, { cls: 'c4' })}
      ${card('Herramientas', html`${Object.entries(TOOLS).map(([key, [label, hint]]) => toggle({ act: 'tool', key, label, hint, on: e.tools[key] === true }))}`, { cls: 'c4', text: 'Expulsar, añadir y similares necesitan que el bot sea administrador del grupo.' })}
      ${card('Ajustes', html`<form class="stack" data-submit="group">
        ${field({ name: 'role', label: 'Función del grupo', value: group.role, options: [['normal', 'Ninguna en especial'], ['primary', 'Principal'], ['admin', 'Administrativo: recibe avisos y denuncias'], ['purga', 'LA PURGA']] })}
        ${field({ name: 'prefix', label: 'Prefijo propio', value: o?.prefix || '', placeholder: `General: ${config.global.prefix}`, maxlength: 4 })}
        ${field({ name: 'rateLimit', label: 'Límite de velocidad', value: o?.rateLimit ?? '', options: [['', 'Como el general'], ['true', 'Activado'], ['false', 'Desactivado']] })}
        ${field({ name: 'ai', label: 'Proveedor de IA', value: o?.providers?.ai || '', options: [['', `Como el general (${config.global.providers.ai})`], 'groq', 'wakafy', 'openai-compatible'] })}
        ${field({ name: 'welcomeMessage', label: 'Mensaje de bienvenida', type: 'textarea', value: e.tools.welcomeMessage || '', maxlength: 1500 })}
        ${field({ name: 'goodbyeMessage', label: 'Mensaje de despedida', type: 'textarea', value: e.tools.goodbyeMessage || '', maxlength: 1500 })}
        <button class="btn primary">Guardar</button></form>`, { cls: 'c4' })}
    </div>
    ${card(plural(members.length, 'participante'), table(['Persona', 'Teléfono', 'Rol', 'Mensajes', 'Última vez'], members.map(item => [html`<span class="row">${face(item.name, item.jid)}<b>${item.name || 'Sin nombre todavía'}</b></span>`, item.phone ? `+${item.phone}` : html`<small>Oculto por WhatsApp</small>`, item.admin ? tag(item.admin === 'superadmin' ? 'Creador' : 'Administrador', 'blue') : 'Miembro', num(item.messages), ago(item.lastSeenAt)]), 'Conecta WhatsApp para ver la lista'), { flush: true })}`;
}

const RULES = { silence: 'Silenciado', ban: 'Sin acceso a comandos' };
const pick = ({ groups }, params) => groups.find(group => group.jid === params.get('grupo')) || groups.find(group => group.rules.length || group.warnings.length) || groups[0];
const groupPicker = (groups, selected, act) => html`<div class="field"><label for="pick">Grupo</label><select id="pick" data-change="${act}">${groups.map(group => html`<option value="${group.jid}" ${raw(group === selected ? 'selected' : '')}>${group.name}</option>`)}</select></div>`;

const moderacion = {
  title: 'Moderación', subtitle: 'Sanciones y advertencias vigentes', load: () => api('/api/moderation'),
  render({ data, params }) {
    if (!data.groups.length) return card('', empty('Todavía no hay grupos con registros', 'Cuando WhatsApp se conecta, SHADOW prepara la base de cada grupo.'));
    const group = pick(data, params);
    return html`<div class="grid">${card('', html`${groupPicker(data.groups, group, 'choose')}`, { cls: 'c6' })}
      ${card('', html`<dl class="facts"><div><dt>Silenciados</dt><dd>${group.summary.activeSilences}</dd></div><div><dt>Vetados</dt><dd>${group.summary.activeBans}</dd></div><div><dt>Advertencias (7 días)</dt><dd>${group.summary.recentWarnings}</dd></div></dl>`, { cls: 'c6' })}</div>
      ${card('Sanciones activas', table(['Persona', 'Sanción', 'Motivo', 'Quién', 'Vence', ''], group.rules.map(rule => [html`<b>${rule.target.name}</b>`, tag(rule.scope ? `${RULES[rule.type] || rule.type}: ${rule.scope}` : RULES[rule.type] || rule.type, rule.type === 'ban' ? 'bad' : 'warn'), rule.reason, rule.actor.name, rule.expiresAt ? when(rule.expiresAt) : 'Sin límite', html`<button class="btn small" data-act="revoke" data-key="${rule.id}">Quitar</button>`]), 'Nadie está sancionado en este grupo'), { flush: true, side: html`<button class="btn small primary" data-act="silence">Silenciar a alguien</button>` })}
      ${card('Advertencias', table(['Persona', 'Motivo', 'Quién', 'Cuándo'], group.warnings.map(item => [html`<b>${item.target.name}</b>`, item.reason, item.actor.name, when(item.createdAt)]), 'Sin advertencias'), { flush: true })}`;
  },
  actions: {
    choose: ({ values, go }) => go('moderacion', { grupo: values }),
    async revoke({ key, data, params, reload }) { if (!await confirm('¿Quitar esta sanción?', 'La persona recupera sus permisos de inmediato.', 'Quitar', false)) return; await post('/api/moderation/revoke', { group: pick(data, params).jid, id: key }); await reload(); return 'Sanción quitada'; },
    async silence({ data, params, reload }) {
      const group = pick(data, params);
      const { items } = await api(`/api/group-members?group=${q(group.jid)}`);
      if (!items.length) throw new Error('Conecta WhatsApp para cargar a los participantes.');
      const values = await ask({ title: `Silenciar en ${group.name}`, text: 'SHADOW borra los mensajes de esa persona. Necesita ser administrador del grupo.', fields: [
        { name: 'target', label: 'Persona', options: items.map(item => [item.jid, `${item.name || (item.phone ? `+${item.phone}` : 'Sin nombre')}${item.name && item.phone ? ` (+${item.phone})` : ''}`]) },
        { name: 'minutes', label: 'Duración', value: '60', options: [['10', '10 minutos'], ['60', '1 hora'], ['1440', '1 día'], ['10080', '7 días'], ['0', 'Sin límite']] },
        { name: 'reason', label: 'Motivo', maxlength: 300, required: true },
      ], ok: 'Silenciar', danger: true });
      if (!values) return;
      await post('/api/moderation/silence', { group: group.jid, ...values });
      await reload();
      return 'Persona silenciada';
    },
  },
};

const denuncias = {
  title: 'Denuncias', subtitle: 'Lo que reportan los miembros', load: () => api('/api/moderation'),
  render({ data }) {
    const open = data.groups.flatMap(group => group.reports.map(item => ({ ...item, group }))).sort((a, b) => b.createdAt - a.createdAt);
    const closed = data.groups.flatMap(group => group.resolved.map(item => ({ ...item, group }))).sort((a, b) => b.createdAt - a.createdAt).slice(0, 40);
    return html`${card(open.length ? plural(open.length, 'denuncia abierta', 'denuncias abiertas') : 'Denuncias abiertas', open.length ? html`<div class="list">${open.map(item => html`<div>${face(item.target.name, item.target.jid)}<div class="grow"><b>${item.target.name}</b> ${item.status === 'auto-silenced' && tag('Silencio automático', 'warn')}<p class="wrap">${item.reason}</p><small>${item.group.name}, denunció ${item.reporter.name}, ${ago(item.createdAt)}</small></div><div class="row end"><button class="btn small" data-act="done" data-key="${item.group.jid}|${item.id}">Atendida</button><button class="btn small" data-act="dismiss" data-key="${item.group.jid}|${item.id}">Descartar</button></div></div>`)}</div>` : empty('Nada pendiente', 'Los miembros denuncian respondiendo a un mensaje con #denunciar y el motivo.'), { flush: true, text: 'Tres denuncias de personas distintas silencian a alguien de forma automática. Descartar levanta ese silencio.' })}
      ${card('Resueltas hace poco', table(['Persona', 'Motivo', 'Grupo', 'Fecha'], closed.map(item => [html`<b>${item.target.name}</b>`, item.reason, item.group.name, when(item.createdAt)]), 'Aún no hay denuncias resueltas'), { flush: true })}`;
  },
  actions: Object.fromEntries([['done', 'resolve', 'Denuncia atendida'], ['dismiss', 'dismiss', 'Denuncia descartada']].map(([name, action, message]) => [name, async ({ key, reload }) => {
    const [group, id] = key.split('|');
    await post('/api/moderation/report', { group, id, action });
    await reload();
    return message;
  }])),
};

const purga = {
  title: 'LA PURGA y Wakaru', subtitle: 'Rondas de actividad de 24 horas',
  load: async () => { const [summary, groups, wakaru] = await Promise.all([api('/api/purga'), api('/api/groups'), api('/api/wakaru')]); return { summary, groups: groups.items, wakaru }; },
  render({ data: { summary: s, groups, wakaru } }) {
    if (!s.available) return card('', empty('LA PURGA no está disponible', s.error || 'El módulo no se cargó. Mira Diagnósticos.'));
    const round = s.active; const linked = s.groups || {};
    const names = new Map(groups.map(group => [group.jid, group.name]));
    const ready = linked.principal?.jid && linked.admin?.jid;
    const left = round ? Math.max(0, round.event.ends_at - Date.now()) / 1000 : 0;
    return html`
      <section class="card core">${reactor(round ? 'bad' : 'ok')}<div>
        <h2>${round ? `Ronda ${round.event.id} en marcha` : 'Sin ronda activa'}</h2>
        <p class="lead">${round ? `Termina en ${span(left)}. ${round.quality.label}` : ready ? 'Al empezar se congela la lista del grupo principal y se cuenta quién participa durante 24 horas. No expulsa a nadie.' : 'Elige el grupo principal y el administrativo para poder empezar.'}</p>
        ${round && html`<dl class="facts"><div><dt>Participantes</dt><dd>${round.total}</dd></div><div><dt>A salvo</dt><dd>${round.saved}</dd></div><div><dt>Sin actividad</dt><dd>${round.inactive}</dd></div><div><dt>Excluidos</dt><dd>${round.excluded}</dd></div><div><dt>Supervivencia</dt><dd>${round.survival}%</dd></div></dl>`}
        <div class="row">${round ? html`<button class="btn" data-act="notice">Enviar aviso</button><button class="btn primary" data-act="finish">Terminar y publicar</button><button class="btn danger" data-act="cancel">Cancelar ronda</button>` : html`<button class="btn primary" data-act="start" ${raw(ready ? '' : 'disabled')}>Empezar ronda</button>`}</div>
      </div></section>
      <div class="grid">
        ${card('Grupos vinculados', html`<div class="stack">${[['principal', 'Principal: donde se mide'], ['admin', 'Administrativo: recibe informes privados']].map(([role, label]) => html`<div class="field"><label for="p-${role}">${label}</label><select id="p-${role}" data-change="link" data-key="${role}" ${raw(round ? 'disabled' : '')}><option value="">Sin elegir</option>${groups.map(group => html`<option value="${group.jid}" ${raw(linked[role]?.jid === group.jid ? 'selected' : '')}>${group.name}</option>`)}</select></div>`)}${linked.principal?.jid && !names.has(linked.principal.jid) && html`<p class="muted">El grupo principal guardado ya no aparece en WhatsApp.</p>`}</div>`, { cls: 'c5' })}
        ${card('Historial', s.history.length ? html`<div class="list">${s.history.map(item => html`<div><div class="grow"><b>${item.action}</b><br><small class="wrap">${item.detail}</small></div><small>${when(item.at)}</small></div>`)}</div>` : empty('Todavía no hubo rondas'), { cls: 'c7', flush: true })}
        ${round && card('Participantes de la ronda', table(['Persona', 'Estado', 'Mensajes', ''], (s.people || []).map(item => [html`<b>${item.name}</b>`, item.excluded ? tag('Excluido') : item.active ? tag('A salvo', 'ok') : tag('Sin actividad', 'warn'), num(item.messages), !item.excluded && html`<button class="btn small" data-act="exclude" data-key="${item.jid}">Excluir</button>`])), { flush: true })}
        ${card('Comparación con Wakaru', html`<details><summary>${plural(wakaru.items.length, 'comando')} de referencia</summary>${table(['Comando', 'En SHADOW', 'Estado', 'Detalle'], wakaru.items.map(item => [item.name, item.adaptedCommand || 'No existe', item.status, item.reason]))}</details>`)}
      </div>`;
  },
  actions: {
    async link({ key, values, reload }) { if (!values) return; await post('/api/purga/link', { role: key, jid: values }); await reload(); return 'Grupo vinculado'; },
    async start({ reload }) { if (!await confirm('¿Empezar LA PURGA?', 'SHADOW anunciará la ronda en el grupo principal y durará 24 horas.', 'Empezar')) return; await post('/api/purga/start'); await reload(); return 'La ronda empezó'; },
    async notice() {
      const values = await ask({ title: 'Enviar aviso', fields: [{ name: 'scope', label: 'Dónde', options: [['public', 'Grupo principal'], ['private', 'Grupo administrativo']] }, { name: 'text', label: 'Mensaje', type: 'textarea', hint: 'Vacío: SHADOW usa su propio aviso.' }], ok: 'Enviar' });
      if (!values) return; await post('/api/purga/notice', values); return 'Aviso enviado';
    },
    async finish({ reload }) { if (!await confirm('¿Terminar ahora?', 'Se publican los informes finales en los dos grupos.', 'Terminar', false)) return; await post('/api/purga/finish'); await reload(); return 'Ronda terminada'; },
    async cancel({ reload }) { if (!await confirm('¿Cancelar la ronda?', 'Se avisa al grupo y se guarda lo registrado hasta ahora.', 'Cancelar ronda')) return; await post('/api/purga/cancel'); await reload(); return 'Ronda cancelada'; },
    async exclude({ key, reload }) { const values = await ask({ title: '¿Excluir de la ronda?', fields: [{ name: 'reason', label: 'Motivo', maxlength: 200 }], ok: 'Excluir' }); if (!values) return; await post('/api/purga/exclude', { jid: key, ...values }); await reload(); return 'Persona excluida de la ronda'; },
  },
};

export const views = { inicio, whatsapp, comunidad, moderacion, denuncias, purga };
