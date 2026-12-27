// Arranque del panel: sesión, navegación, tiempo real (WebSocket) y acciones.
// Todas las peticiones que cambian algo llevan la cabecera x-csrf-token (ver api() en ui.js).
import { $, api, ask, empty, formValues, html, icon, mountCharts, post, reactor, redrawCharts, session, toast } from './ui.js';
import * as operate from './views-operate.js';
import * as manage from './views-manage.js';
import * as system from './views-system.js';

const VIEWS = { ...operate.views, ...manage.views, ...system.views };
const main = $('#main');
const live = { status: null, telemetry: null, history: [], operations: [] };
const current = { name: null, view: null, data: null, params: new URLSearchParams(), token: 0 };
let socket = null;
let retry = 0;

/* Aspecto */
const applyTheme = theme => {
  document.documentElement.dataset.theme = theme;
  $('meta[name="theme-color"]').content = theme === 'light' ? '#e6ebf4' : '#05070d';
  try { localStorage.setItem('shadow_cc_theme', theme); } catch {}
};
try { applyTheme(localStorage.getItem('shadow_cc_theme') === 'light' ? 'light' : 'dark'); } catch {}

for (const link of document.querySelectorAll('#nav a')) link.innerHTML = html`${icon(link.hash.slice(2))}<span>${link.textContent}</span>`;
for (const button of document.querySelectorAll('.top .icon-btn')) button.innerHTML = icon(button.dataset.act);
$('.login-art').innerHTML = reactor();
$('#dock').innerHTML = html`${[['inicio', 'Inicio'], ['comunidad', 'Grupos'], ['moderacion', 'Moderar'], ['whatsapp', 'WhatsApp']].map(([name, text]) => html`<a href="#/${name}">${icon(name)}${text}</a>`)}<button data-act="menu">${icon('menu')}Más</button>`;

/* Navegación */
const context = () => ({ data: current.data, live, params: current.params, reload, go, repaint });
const go = (name, params = {}) => { const query = new URLSearchParams(params).toString(); location.hash = `#/${name}${query ? `?${query}` : ''}`; };

function paint() {
  const view = current.view;
  main.innerHTML = html`<div class="view">${view.render(context())}</div>`;
  mountCharts(main);
  loadPhotos();
}
/** Repinta sin perder lo que la persona está escribiendo ni el lugar donde va leyendo. */
function repaint() {
  const active = document.activeElement;
  if (main.contains(active) && active.matches('input:not([type=checkbox]),textarea')) return false;
  if (main.querySelector('form[data-dirty]') || $('dialog[open]')) return false;
  const top = main.scrollTop;
  paint();
  main.scrollTop = top;
  return true;
}

async function open({ quiet = false } = {}) {
  if (!session.data) return;
  const [name, query] = location.hash.replace(/^#\/?/, '').split('?');
  const view = VIEWS[name] || VIEWS.inicio;
  const changed = current.view !== view;
  Object.assign(current, { name: VIEWS[name] ? name : 'inicio', view, params: new URLSearchParams(query) });
  const token = ++current.token;
  for (const link of document.querySelectorAll('#nav a, .dock a')) link.toggleAttribute('aria-current', link.hash === `#/${current.name}`);
  $('#title').textContent = view.title;
  $('#subtitle').textContent = view.subtitle;
  document.title = `${view.title} · SHADOW CONTROL CENTER`;
  menu(false);
  if (changed && !quiet) { main.innerHTML = '<div class="loading" role="status" aria-label="Cargando"><i></i><i></i></div>'; main.scrollTop = 0; }
  const spinner = $('.top [data-act="refresh"]');
  spinner.classList.add('busy');
  try {
    const data = await view.load(current.params);
    if (token !== current.token) return;
    current.data = data;
    if (data?.status) { live.status = data.status; live.telemetry = data.status.telemetry; }
    if (data?.history?.length) live.history = data.history;
    if (quiet) repaint(); else paint();
    header();
  } catch (error) {
    if (token !== current.token || !session.data) return;
    if (quiet) return;
    main.innerHTML = html`<div class="card">${empty('No se pudo cargar esta sección', error.message)}<div class="row end"><button class="btn primary" data-act="refresh">Reintentar</button></div></div>`;
  } finally { if (token === current.token) spinner.classList.remove('busy'); }
}
const reload = () => open({ quiet: true });
addEventListener('hashchange', () => open());

function menu(show) {
  $('#side').classList.toggle('open', show);
  $('#veil').hidden = !show;
}
$('#veil').onclick = () => menu(false);

const PHASES = { open: ['ok', 'Conectado'], qr: ['warn', 'Falta vincular'], connecting: ['warn', 'Conectando'], reconnecting: ['warn', 'Reconectando'], starting: ['warn', 'Iniciando'], stopping: ['warn', 'Cerrando'] };
function header() {
  const wa = live.status?.whatsapp;
  if (!wa) return;
  const [kind, text] = PHASES[wa.phase] || ['bad', 'Desconectado'];
  $('#link-state').innerHTML = html`<span class="led ${kind}"></span><span>${text}</span>`;
  $('#link-state').setAttribute('aria-label', `WhatsApp: ${text}`);
  $('#must-change').hidden = !session.data?.mustChange;
}

async function loadPhotos() {
  const faces = [...main.querySelectorAll('[data-photo]')].slice(0, 60);
  // De cuatro en cuatro: pedir todas a la vez haría que WhatsApp limite al bot.
  const worker = async () => {
    for (let node = faces.shift(); node; node = faces.shift()) {
      if (!node.isConnected) continue;
      const jid = node.dataset.photo;
      const { photoUrl } = await api(`/api/contacts/${encodeURIComponent(jid)}/photo`).catch(() => ({}));
      if (!photoUrl?.startsWith('https://') || !node.isConnected) continue;
      const image = new Image();
      image.className = node.className; image.alt = ''; image.referrerPolicy = 'no-referrer';
      image.onload = () => node.replaceWith(image);
      image.src = photoUrl;
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

/* Tiempo real */
function connect() {
  if (!session.data || socket) return;
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.onopen = () => { if (retry) reload(); retry = 0; $('#offline').hidden = true; };
  socket.onclose = () => {
    socket = null;
    if (!session.data) return;
    if (retry++ > 0) $('#offline').hidden = false;
    setTimeout(async () => {
      // Si la sesión terminó, esto lleva a la entrada en vez de reintentar para siempre.
      await api('/api/time').catch(() => {});
      connect();
    }, Math.min(30_000, 1500 * retry));
  };
  socket.onmessage = event => { try { receive(JSON.parse(event.data)); } catch (error) { console.error(error); } };
}

let quietReload = 0;
function receive({ type, data }) {
  if (type === 'telemetry') {
    live.telemetry = data;
    if (live.status) live.status.telemetry = data;
    const last = live.history.at(-1);
    if (!last || data.at - last.at >= 10_000) {
      live.history.push({ at: data.at, cpu: data.cpu.systemPercent, process: data.cpu.processPercent, ram: data.memory.systemUsedPercent, rss: data.memory.rssBytes, lag: data.eventLoop.lagP95Ms, messages: data.rates.messagesPerMin, commands: data.rates.commandsPerMin, errors: data.rates.errorsPerMin, queue: data.queuePending });
      if (live.history.length > 360) live.history.shift();
      redrawCharts(main);
    }
  } else if (type === 'connection') {
    live.status = data;
    header();
  } else if (type === 'operation') {
    const known = live.operations.find(item => item.operationId === data.operationId);
    live.operations = [{ ...known, ...data }, ...live.operations.filter(item => item !== known)].slice(0, 30);
  }
  current.view?.live?.(type, data, context());
  if (current.view?.reloadOn?.includes(type)) { clearTimeout(quietReload); quietReload = setTimeout(reload, 700); }
}

/* Acciones: data-act en botones, data-change en interruptores, data-submit en formularios */
const actions = {
  menu: () => menu(!$('#side').classList.contains('open')),
  theme: () => applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'),
  refresh: () => open({ quiet: main.querySelector('.view') !== null }),
  search: palette,
  async logout() { await post('/api/auth/logout').catch(() => {}); leave(); },
};

async function run(action, element, values) {
  if (!action || element.getAttribute('aria-busy') === 'true') return;
  element.setAttribute('aria-busy', 'true');
  try {
    const message = await action({ ...context(), element, key: element.dataset.key || '', values });
    if (typeof message === 'string') toast(message);
  } catch (error) {
    toast(error.message, 'bad');
    if (element.matches('[type=checkbox]')) element.checked = !element.checked;
  } finally { element.removeAttribute('aria-busy'); }
}
const actionOf = name => current.view?.actions?.[name] || actions[name];

document.addEventListener('click', event => {
  const button = event.target.closest('[data-act]');
  if (button) run(actionOf(button.dataset.act), button);
});
document.addEventListener('change', event => {
  const input = event.target.closest('[data-change]');
  if (input) run(actionOf(input.dataset.change), input, input.type === 'checkbox' ? input.checked : input.value);
});
document.addEventListener('submit', event => {
  const form = event.target.closest('[data-submit]');
  if (!form) return;
  event.preventDefault();
  delete form.dataset.dirty;
  document.activeElement?.blur();
  run(actionOf(form.dataset.submit), form, formValues(form));
});
// Un formulario a medio llenar no se repinta con datos nuevos.
document.addEventListener('input', event => { const form = event.target.closest('main form[data-submit]'); if (form) form.dataset.dirty = '1'; });
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && session.data) { event.preventDefault(); palette(); }
  if (event.key === 'Escape') menu(false);
});

/* Buscador */
let index = null;
async function palette() {
  const dialog = $('#palette'); const input = $('#palette-input');
  if (dialog.open) return;
  dialog.showModal(); input.value = ''; input.focus();
  index = Object.entries(VIEWS).map(([name, view]) => ({ text: view.title, note: view.subtitle, icon: name, hash: `#/${name}` }));
  const show = (extra = []) => {
    const words = input.value.trim().toLowerCase();
    const found = [...index.filter(item => `${item.text} ${item.note}`.toLowerCase().includes(words)), ...extra].slice(0, 12);
    $('#palette-results').innerHTML = html`<div class="list">${found.map(item => html`<a class="item" role="option" href="${item.hash}">${icon(item.icon)}<span class="grow"><b>${item.text}</b><br><small>${item.note}</small></span></a>`)}</div>${!found.length && empty('Sin resultados')}`;
  };
  show();
  Promise.all([api('/api/commands'), api('/api/groups')]).then(([commands, groups]) => {
    index.push(...commands.items.filter(item => item.isPrimary).map(item => ({ text: item.command, note: item.description, icon: 'comandos', hash: `#/comandos?q=${encodeURIComponent(item.command)}` })),
      ...groups.items.map(group => ({ text: group.name, note: `${group.participantCount} participantes`, icon: 'comunidad', hash: `#/comunidad?grupo=${encodeURIComponent(group.jid)}` })));
    show();
  }).catch(() => {});
  let timer;
  input.oninput = () => {
    show();
    clearTimeout(timer);
    if (input.value.trim().length < 2) return;
    timer = setTimeout(async () => {
      const people = await api(`/api/contacts?limit=5&search=${encodeURIComponent(input.value.trim())}`).catch(() => ({ items: [] }));
      show(people.items.map(item => ({ text: item.name || `+${item.phone || item.lid}`, note: item.phone ? `+${item.phone}` : 'Persona', icon: 'comunidad', hash: `#/comunidad?ver=personas&q=${encodeURIComponent(item.phone || item.name || item.lid)}` })));
    }, 250);
  };
  input.onkeydown = event => {
    const first = $('#palette-results a');
    if (event.key === 'Enter' && first) first.click();
    if (event.key === 'ArrowDown') { event.preventDefault(); first?.focus(); }
  };
}
$('#palette').addEventListener('click', event => { if (event.target.closest('a') || event.target.id === 'palette') $('#palette').close(); });

/* Sesión */
function leave() {
  session.data = null;
  socket?.close();
  current.view = null; current.data = null; main.innerHTML = '';
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('#shell').hidden = true;
  $('#login').hidden = false;
  $('#login-code-row').hidden = true;
  $('#login-form').reset();
  $('#login-password').focus();
}
session.onExpired = () => { if (session.data) { leave(); toast('Tu sesión terminó. Entra de nuevo.', 'bad'); } };

function enter(data) {
  session.data = data;
  $('#login').hidden = true;
  $('#shell').hidden = false;
  if (!location.hash) history.replaceState(null, '', '#/inicio');
  retry = 0;
  connect();
  open();
  if (!live.status) api('/api/dashboard').then(result => { live.status = result.status; header(); }).catch(() => {});
}

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('button', event.target); const problem = $('#login-error');
  button.setAttribute('aria-busy', 'true');
  problem.hidden = true;
  try {
    await api('/api/auth/login', { method: 'POST', body: formValues(event.target) });
    event.target.reset();
    enter(await api('/api/auth/session'));
  } catch (error) {
    if (error.data?.needsCode) { $('#login-code-row').hidden = false; $('#login-code').value = ''; $('#login-code').focus(); }
    problem.textContent = error.message;
    problem.hidden = Boolean(error.data?.needsCode) && !event.target.code.dataset.tried;
    if (error.data?.needsCode) event.target.code.dataset.tried = '1';
  } finally { button.removeAttribute('aria-busy'); }
});

api('/api/auth/session').then(enter).catch(leave);
