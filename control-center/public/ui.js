// Piezas comunes del panel: plantillas seguras, API, ventanas, formatos y gráficos.

export const $ = (selector, root = document) => root.querySelector(selector);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ESCAPES[char]);
class Safe { constructor(text) { this.text = text; } toString() { return this.text; } }
export const raw = text => new Safe(text);
const piece = value => (value instanceof Safe ? value.text
  : Array.isArray(value) ? value.map(piece).join('')
    : value === false || value === null || value === undefined ? '' : esc(value));
/** Todo lo que se interpola queda escapado; solo pasa intacto lo que creó otra plantilla html``. */
export const html = (strings, ...values) => new Safe(strings.reduce((out, text, i) => out + piece(values[i - 1]) + text));

const PATHS = {
  inicio: 'M3 13l9-9 9 9M6 11v9h12v-9M10 20v-5h4v5', whatsapp: 'M4 20l1.4-4.2A8 8 0 1 1 9 19zM9 9v2l4 4h2l1-2-2-1-1 1-2-2 1-1-1-2z',
  comunidad: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20v-2l3-3h6l3 3v2M16 5a3 3 0 0 1 0 6M18 15l3 3v2', moderacion: 'M12 3l8 3v6c0 4-3 7-8 9-5-2-8-5-8-9V6zM9 12h6',
  denuncias: 'M5 21V4h13l-3 4 3 4H5', purga: 'M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-2 1-3 2-4 0 2 1 3 2 3 1-3-1-6 2-10z', comandos: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5',
  modulos: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.500 13v7M13 16.500h7', descargas: 'M12 4v11M7 11l5 5 5-5M4 20h16', ia: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4M10 10h4v4h-4z',
  proveedores: 'M4 5h16v5H4zM4 14h16v5H4zM7 7.500h.01M7 16.500h.01M11 7.500h6M11 16.500h6', rendimiento: 'M3 13h4l3-8 4 14 3-6h4', logs: 'M5 3h10l4 4v14H5zM8 11h8M8 14h8M8 17h5', datos: 'M4 6c0-4 16-4 16 0v12c0 4-16 4-16 0zM4 6c0 4 16 4 16 0M4 12c0 4 16 4 16 0',
  respaldos: 'M4 8h16v12H4zM4 8l3-4h10l3 4M12 11v6M9 14l3 3 3-3', diagnosticos: 'M5 4v5a4 4 0 0 0 8 0V4M9 13v2a5 5 0 0 0 10 0v-2M19 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4', seguridad: 'M6 11h12v10H6zM8 11V8a4 4 0 0 1 8 0v3M12 15v2',
  configuracion: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500v5M9 14.500v5', menu: 'M4 7h16M4 12h16M4 17h10', theme: 'M12 3a9 9 0 1 0 0 18zM12 3v18', refresh: 'M20 5v5h-5M4 19v-5h5M19 10a7 7 0 0 0-13-2M5 14a7 7 0 0 0 13 2', logout: 'M10 4H4v16h6M14 8l4 4-4 4M18 12H9',
};
export const icon = name => raw(`<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name] || ''}"/></svg>`);

/* API */
export const session = { data: null, onExpired: () => {} };
export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && session.data?.csrfToken) headers['x-csrf-token'] = session.data.csrfToken;
  let response;
  try {
    response = await fetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new Error('No hay conexión con SHADOW.'); }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (response.status === 401 && !path.startsWith('/api/auth/')) session.onExpired();
  throw Object.assign(new Error(data.error || `SHADOW respondió ${response.status}.`), { status: response.status, data });
}
export const post = (path, body = {}) => api(path, { method: 'POST', body });
export const patch = (path, body) => api(path, { method: 'PATCH', body });

/* Avisos y ventanas */
export function toast(text, kind = 'ok') {
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  node.textContent = text;
  $('#toasts').append(node);
  setTimeout(() => node.remove(), kind === 'bad' ? 7000 : 4000);
}

/** Ventana con formulario. Devuelve los valores, o null si se cancela. */
export function ask({ title, text = '', fields = [], content = '', ok = 'Aceptar', danger = false, cancel = 'Cancelar' }) {
  const dialog = $('#dialog');
  dialog.innerHTML = html`<h2>${title}</h2>${text && html`<p>${text}</p>`}
    <form method="dialog">${content}${fields.map(field)}
      <div class="row end">${cancel && html`<button class="btn" value="cancel" formnovalidate>${cancel}</button>`}<button class="btn ${danger ? 'danger' : 'primary'}" value="ok">${ok}</button></div>
    </form>`;
  dialog.returnValue = '';
  dialog.showModal();
  $('input,select,textarea', dialog)?.focus();
  // Con Intro se activa el primer botón del formulario, que sería Cancelar.
  dialog.onkeydown = event => {
    if (event.key !== 'Enter' || !event.target.matches('input,select')) return;
    event.preventDefault();
    $('button[value="ok"]', dialog).click();
  };
  return new Promise(resolve => {
    dialog.onclose = () => {
      const values = dialog.returnValue === 'ok' ? formValues($('form', dialog)) : null;
      dialog.innerHTML = '';
      resolve(values);
    };
  });
}
export const confirm = (title, text, ok, danger = true) => ask({ title, text, ok, danger });
export const passwordField = { name: 'password', label: 'Tu contraseña del panel', type: 'password', required: true, autocomplete: 'current-password' };

export function field({ name, label, type = 'text', value = '', options, hint, required, full, ...rest }) {
  const id = `f-${name}`;
  const attrs = raw(Object.entries(rest).filter(([, v]) => v !== undefined && v !== false).map(([k, v]) => `${k}="${esc(v)}"`).join(' ') + (required ? ' required' : ''));
  const control = options ? html`<select id="${id}" name="${name}" ${attrs}>${options.map(option => {
    const [val, text] = Array.isArray(option) ? option : [option, option];
    return html`<option value="${val}" ${raw(String(val) === String(value ?? '') ? 'selected' : '')}>${text}</option>`;
  })}</select>`
    : type === 'textarea' ? html`<textarea id="${id}" name="${name}" ${attrs}>${value}</textarea>`
      : html`<input id="${id}" name="${name}" type="${type}" value="${value ?? ''}" ${attrs}>`;
  return html`<div class="field ${full ? 'full' : ''}"><label for="${id}">${label}</label>${control}${hint && html`<small>${hint}</small>`}</div>`;
}
export const toggle = ({ act, key = '', label, hint, on, disabled }) => html`<label class="switch"><span>${label}${hint && html`<small>${hint}</small>`}</span><input type="checkbox" role="switch" data-change="${act}" data-key="${key}" ${raw(on ? 'checked' : '')} ${raw(disabled ? 'disabled' : '')}></label>`;
export const formValues = form => Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, typeof value === 'string' ? value : null]));

/* Formatos */
export const num = value => Number(value || 0).toLocaleString('es-CO');
export function bytes(value) {
  let n = Number(value) || 0; let unit = 0;
  while (n >= 1024 && unit < 4) { n /= 1024; unit++; }
  return `${n.toLocaleString('es-CO', { maximumFractionDigits: n < 10 && unit ? 1 : 0 })} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}`;
}
export const day = text => new Date(`${text}T12:00:00`).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });
export const ms = value => { const n = Number(value) || 0; return n >= 1000 ? `${(n / 1000).toLocaleString('es-CO', { maximumFractionDigits: 1 })} s` : `${Math.round(n)} ms`; };
export function span(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const [d, h, m] = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60)];
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`;
}
export const when = at => (at ? new Date(Number(at)).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'nunca');
export const ago = at => (!at ? 'nunca' : Date.now() - at < 60_000 ? 'ahora' : Date.now() - at < 7 * 86_400_000 ? `hace ${span((Date.now() - at) / 1000)}` : when(at));
export const plural = (n, one, many = `${one}s`) => `${num(n)} ${Number(n) === 1 ? one : many}`;

export const tag = (text, kind = '') => html`<span class="tag ${kind}">${text}</span>`;
export const empty = (title, text = '') => html`<div class="empty"><b>${title}</b>${text}</div>`;
export const card = (title, body, { cls = '', side = '', text = '', flush = false } = {}) => html`<section class="card ${cls} ${flush ? 'flush' : ''}">${title && html`<header><h2>${title}</h2>${side}${text && html`<p>${text}</p>`}</header>`}${body}</section>`;
export function face(name, jid = '', photo = '', big = false) {
  const letter = [...String(name || '').replace(/[^\p{L}\p{N}]/gu, '')][0] || '?';
  return photo ? html`<img class="face ${big ? 'big' : ''}" src="${photo}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : html`<span class="face ${big ? 'big' : ''}" ${raw(jid ? `data-photo="${esc(jid)}"` : '')} aria-hidden="true">${letter.toUpperCase()}</span>`;
}
export const qr = data => html`<div class="qr"><svg viewBox="-2 -2 ${data.size + 4} ${data.size + 4}" role="img" aria-label="Código QR"><path d="${data.path}" fill="#000"/></svg></div>`;
export const table = (heads, rows, none = 'Todavía no hay datos') => (rows.length ? html`<div class="scroll"><table class="cards"><thead><tr>${heads.map(head => html`<th>${head}</th>`)}</tr></thead><tbody>${rows.map(cells => html`<tr>${cells.map((cell, i) => html`<td data-l="${heads[i]}">${cell}</td>`)}</tr>`)}</tbody></table></div>` : empty(none));

export function reactor(kind = 'ok') {
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const a = (i * Math.PI) / 30; const inner = i % 5 ? 106 : 101;
    return `M${(120 + Math.cos(a) * inner).toFixed(1)} ${(120 + Math.sin(a) * inner).toFixed(1)}L${(120 + Math.cos(a) * 111).toFixed(1)} ${(120 + Math.sin(a) * 111).toFixed(1)}`;
  }).join('');
  return raw(`<svg class="reactor" data-s="${kind}" viewBox="0 0 240 240" fill="none" stroke="currentColor" aria-hidden="true"><path d="${ticks}" opacity=".55"/><g class="spin"><circle cx="120" cy="120" r="92" stroke-width="7" stroke-dasharray="96 18 30 18 150 18 64 184" opacity=".85"/></g><g class="spin rev"><circle cx="120" cy="120" r="78" stroke-width="2" stroke-dasharray="6 9" opacity=".7"/><path d="M120 34v14M120 192v14M34 120h14M192 120h14" stroke-width="3"/></g><g class="beat"><path d="M120 62 170 91v58l-50 29-50-29V91z" fill="currentColor" fill-opacity=".12" stroke-width="2.500"/><path d="M144 98h-38l-12 12v7l12 9h28l12 9v7l-12 12H94" stroke-width="9" stroke-linejoin="bevel"/></g></svg>`);
}

/* Gráficos: SVG con cursor y etiqueta; una sola escala por gráfico */
const charts = new Map();
let chartId = 0;
/** series: [{ key, label, cls, fmt }] · points: [{ at, ...valores }] */
export function lineChart({ points, series, max, fmt = num, short = false }) {
  const id = `chart-${++chartId}`;
  charts.set(id, { points, series, max, fmt });
  return html`<div class="chart ${short ? 'short' : ''}" id="${id}">${series.length > 1 && html`<div class="legend">${series.map(s => html`<span><i class="${s.cls}"></i>${s.label} <b data-last="${s.key}"></b></span>`)}</div>`}
    <svg role="img" aria-label="${series.map(s => s.label).join(', ')} a lo largo del tiempo"></svg><div class="tip" hidden></div></div>`;
}
// Topes cuya mitad también es un número entero: el eje cuenta mensajes, no medios mensajes.
const niceMax = value => { const p = 10 ** Math.floor(Math.log10(Math.max(1, value))); return [2, 4, 10].map(n => n * p).find(n => n >= value) || value; };
const clock = at => new Date(at).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });

function draw(node, config) {
  const svg = $('svg', node); const { points, series, fmt } = config;
  const w = svg.clientWidth; const h = svg.clientHeight; if (!w) return;
  const box = { l: 44, r: 12, t: 10, b: 24 };
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  for (const s of series) { const last = $(`[data-last="${s.key}"]`, node); if (last) last.textContent = points.length ? fmt(points.at(-1)[s.key]) : ''; }
  if (points.length < 2) { svg.innerHTML = html`<text x="${w / 2}" y="${h / 2}" text-anchor="middle">Reuniendo las primeras mediciones…</text>`; return; }
  const top = config.max || niceMax(Math.max(1, ...points.flatMap(p => series.map(s => Number(p[s.key]) || 0))));
  const [from, to] = [points[0].at, points.at(-1).at];
  const x = at => box.l + ((at - from) / (to - from || 1)) * (w - box.l - box.r);
  const y = value => h - box.b - (Math.min(top, value) / top) * (h - box.t - box.b);
  config.x = x; config.y = y;
  svg.innerHTML = html`${[0, .5, 1].map(part => html`<line class="gridline" x1="${box.l}" x2="${w - box.r}" y1="${y(top * part)}" y2="${y(top * part)}"/><text x="${box.l - 8}" y="${y(top * part) + 4}" text-anchor="end">${fmt(top * part)}</text>`)}
    <text x="${box.l}" y="${h - 5}">${clock(from)}</text><text x="${w - box.r}" y="${h - 5}" text-anchor="end">${clock(to)}</text>
    ${series.map(s => html`<path class="${s.cls}" d="${points.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)} ${y(Number(p[s.key]) || 0).toFixed(1)}`).join('')}"/>`)}<g class="hover"></g>`;
}
const observer = new ResizeObserver(entries => entries.forEach(({ target }) => { const node = target.closest('.chart'); const config = charts.get(node?.id); if (config) draw(node, config); }));
export function mountCharts(root) {
  for (const id of charts.keys()) if (!document.getElementById(id)) charts.delete(id);
  for (const node of root.querySelectorAll('.chart')) {
    const config = charts.get(node.id); if (!config || config.ready) continue;
    config.ready = true;
    const svg = $('svg', node); const tip = $('.tip', node);
    observer.observe(svg);
    svg.addEventListener('pointermove', event => {
      if (!config.x) return;
      const px = event.clientX - svg.getBoundingClientRect().left;
      const point = config.points.reduce((best, p) => (Math.abs(config.x(p.at) - px) < Math.abs(config.x(best.at) - px) ? p : best));
      const cx = config.x(point.at);
      $('.hover', svg).innerHTML = html`<line class="cross" x1="${cx}" x2="${cx}" y1="10" y2="${svg.clientHeight - 24}"/>`;
      tip.hidden = false;
      tip.innerHTML = html`<small>${clock(point.at)}</small>${config.series.map(s => html`<div><i class="${s.cls}"></i>${s.label}<b>${config.fmt(point[s.key])}</b></div>`)}`;
      tip.style.left = `${Math.max(0, Math.min(cx + 12, svg.clientWidth - tip.offsetWidth))}px`;
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; const hover = $('.hover', svg); if (hover) hover.innerHTML = ''; });
  }
}
/** Añade una medición en vivo a los gráficos que siguen la historia compartida. */
export function redrawCharts(root) { for (const node of root.querySelectorAll('.chart')) { const config = charts.get(node.id); if (config) draw(node, config); } }

/** Barras horizontales ordenadas; el valor va escrito al lado. */
export function bars(rows, { fmt = num, none = 'Todavía no hay datos' } = {}) {
  if (!rows.length) return empty(none);
  const top = Math.max(...rows.map(row => row.value), 1);
  return html`<div class="bars">${rows.map(row => html`<div><span class="clip">${row.label}</span><span class="num">${fmt(row.value)}${row.note && html` <small>${row.note}</small>`}</span><progress max="${top}" value="${row.value}" aria-label="${row.label}"></progress></div>`)}</div>`;
}
/** Columnas por día con etiqueta al pasar por encima. */
export function dayColumns(rows, { value, label, none }) {
  if (!rows.length) return empty(none);
  const top = Math.max(...rows.map(value), 1); const step = 100 / rows.length; const width = Math.min(step * .7, 7);
  return html`<div class="chart short"><svg viewBox="0 0 100 46" preserveAspectRatio="none" role="img" aria-label="${label}">${rows.map((row, i) => {
    const height = Math.max(1, (value(row) / top) * 44);
    return html`<rect class="k1" x="${i * step + (step - width) / 2}" y="${46 - height}" width="${width}" height="${height}"><title>${day(row.day)}: ${num(value(row))}</title></rect>`;
  })}</svg></div><div class="row"><small>${day(rows[0].day)}</small><small class="grow right">${rows.length > 1 ? day(rows.at(-1).day) : ''}</small></div>`;
}
