(() => {
  'use strict';

  const VIEW_META = {
    dashboard: ['Dashboard Principal', 'Estado operativo y métricas en tiempo real'],
    performance: ['Rendimiento y Optimización', 'Latencias reales p50/p95/p99, Event Loop y alertas'],
    groups: ['Administración de Grupos', 'Configuración independiente y herencia global por grupo'],
    contacts: ['Contactos', 'Participantes observados, grupos compartidos y actividad'],
    permissions: ['Administración de Permisos', 'Propietarios, administradores del bot, usuarios y comandos'],
    commands: ['Módulos y Comandos', 'Registro real de comandos, alias y estado de módulos'],
    purga: ['LA PURGA y Wakaru', 'Eventos, participantes, reportes y auditoría de referencia'],
    downloads: ['Descargas, IA y APIs', 'Historial de descargas y proveedores configurados'],
    errors: ['Logs y Centro de Errores', 'Captura estructurada, correlación, exportación y diagnóstico'],
    settings: ['Configuración Global', 'Servidor web, LAN, retención, auditoría y contraseña'],
  };

  const state = {
    view: 'dashboard',
    session: null,
    dashboard: null,
    telemetry: null,
    groups: [],
    selectedGroupJid: null,
    selectedGroupConfig: null,
    contacts: { total: 0, items: [] },
    permissions: null,
    modules: null,
    commands: [],
    prefix: '#',
    purga: null,
    wakaru: null,
    downloads: { total: 0, items: [] },
    errors: { total: 0, items: [] },
    settings: null,
    audit: [],
    historySeries: [],
    ws: null,
    wsConnected: false,
    theme: localStorage.getItem('shadow_cc_theme') || 'dark',
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const safePhotoUrl = url => {
    const val = String(url || '').trim();
    if (!val) return '';
    if (/^https:\/\//i.test(val) || /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(val)) return val;
    return '';
  };

  function fmtBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
  }

  function fmtDate(ts) {
    if (!ts) return '—';
    try { return new Date(Number(ts)).toLocaleString('es-CO'); } catch { return '—'; }
  }

  function toast(message, kind = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    $('#toast-container').appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  function confirmModal(title, message, okLabel = 'Confirmar') {
    return new Promise(resolve => {
      $('#confirm-title').textContent = title;
      $('#confirm-body').textContent = message;
      $('#confirm-ok').textContent = okLabel;
      $('#confirm-modal').classList.remove('hidden');
      const done = answer => {
        $('#confirm-modal').classList.add('hidden');
        $('#confirm-ok').onclick = null;
        $('#confirm-cancel').onclick = null;
        $('#confirm-close').onclick = null;
        resolve(answer);
      };
      $('#confirm-ok').onclick = () => done(true);
      $('#confirm-cancel').onclick = () => done(false);
      $('#confirm-close').onclick = () => done(false);
    });
  }

  async function api(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (method !== 'GET' && method !== 'HEAD' && state.session?.csrfToken) {
      headers['x-csrf-token'] = state.session.csrfToken;
    }
    const res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/auth/login') {
      state.session = null;
      closeWs();
      showLogin();
      throw new Error(data.error || 'Sesión expirada.');
    }
    if (!res.ok) throw new Error(data.error || `Error HTTP ${res.status}`);
    return data;
  }

  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    localStorage.setItem('shadow_cc_theme', state.theme);
  }

  function showLogin() {
    $('#app-shell').classList.add('hidden');
    $('#login-screen').classList.remove('hidden');
    $('#login-password').focus();
  }

  function showApp() {
    $('#login-screen').classList.add('hidden');
    $('#app-shell').classList.remove('hidden');
    $('#must-change-banner').classList.toggle('hidden', !state.session?.mustChange);
  }

  function updateHeaderBadges() {
    const wa = state.dashboard?.status?.whatsapp;
    const badge = $('#wa-badge');
    if (wa?.connected) {
      badge.innerHTML = `<span class="status-led ok"></span><span>WhatsApp: +${esc(wa.phoneNumber || 'Conectado')}</span>`;
    } else {
      badge.innerHTML = `<span class="status-led danger"></span><span>WhatsApp: Desconectado</span>`;
    }
    const wsEl = $('#ws-status');
    wsEl.innerHTML = state.wsConnected
      ? `<span class="status-led ok"></span><span>Tiempo real activo</span>`
      : `<span class="status-led warn"></span><span>Reconectando WS…</span>`;
  }

  function pushTelemetryPoint(snap) {
    if (!snap || !snap.at) return;
    state.historySeries.push({
      at: snap.at,
      cpu: snap.cpu?.processPercent || 0,
      ram: snap.memory?.systemUsedPercent || 0,
      lag: snap.eventLoop?.lagP95Ms || 0,
      msgRate: snap.rates?.messagesPerMin || 0,
      cmdRate: snap.rates?.commandsPerMin || 0,
    });
    if (state.historySeries.length > 40) state.historySeries.shift();
  }

  function drawLineChart(canvas, seriesList) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(140, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mutedColor = getComputedStyle(document.documentElement).getPropertyValue('--border').trim() || '#24324a';
    const textColor = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim() || '#8ea0bc';

    ctx.strokeStyle = mutedColor;
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const pointsCount = state.historySeries.length;
    if (pointsCount < 2) {
      ctx.fillStyle = textColor;
      ctx.font = '12px system-ui';
      ctx.fillText('Recopilando muestras en tiempo real…', 12, h / 2);
      return;
    }

    const maxVal = Math.max(
      10,
      ...seriesList.flatMap(s => state.historySeries.map(p => Number(p[s.key]) || 0)),
    );

    seriesList.forEach(s => {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      state.historySeries.forEach((pt, idx) => {
        const x = (idx / (pointsCount - 1)) * (w - 16) + 8;
        const val = Number(pt[s.key]) || 0;
        const y = h - 18 - (val / maxVal) * (h - 32);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });

    let lx = 10;
    ctx.font = '11px system-ui';
    seriesList.forEach(s => {
      ctx.fillStyle = s.color;
      ctx.fillRect(lx, 8, 8, 8);
      ctx.fillStyle = textColor;
      const latest = state.historySeries.at(-1)?.[s.key] ?? 0;
      const label = `${s.label}: ${latest}${s.unit || ''}`;
      ctx.fillText(label, lx + 12, 16);
      lx += ctx.measureText(label).width + 26;
    });
  }

  function connectWs() {
    closeWs();
    if (!state.session) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;
    ws.onopen = () => {
      state.wsConnected = true;
      updateHeaderBadges();
    };
    ws.onclose = () => {
      state.wsConnected = false;
      updateHeaderBadges();
      if (state.session) setTimeout(connectWs, 3000);
    };
    ws.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'telemetry' && msg.data) {
          if (state.dashboard?.status) state.dashboard.status.telemetry = msg.data;
          pushTelemetryPoint(msg.data);
          if (state.view === 'dashboard') renderDashboardLiveCharts();
        } else if (msg.type === 'connection' && msg.data) {
          if (state.dashboard) state.dashboard.status = msg.data;
          updateHeaderBadges();
          if (state.view === 'dashboard') renderCurrentView();
        } else if (msg.type === 'activity' && msg.data) {
          if (state.dashboard?.recentActivity) {
            state.dashboard.recentActivity.unshift(msg.data);
            state.dashboard.recentActivity = state.dashboard.recentActivity.slice(0, 20);
          }
          if (state.view === 'dashboard') renderCurrentView();
        } else if (msg.type === 'error' && msg.data) {
          toast(`Nuevo error en ${msg.data.module}: ${msg.data.message}`, 'error');
        }
      } catch {}
    };
  }

  function closeWs() {
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
    state.wsConnected = false;
  }

  function renderDashboardLiveCharts() {
    drawLineChart($('#chart-resources'), [
      { key: 'cpu', label: 'CPU', color: '#38bdf8', unit: '%' },
      { key: 'ram', label: 'RAM', color: '#22c55e', unit: '%' },
      { key: 'lag', label: 'Lag p95', color: '#f59e0b', unit: 'ms' },
    ]);
    drawLineChart($('#chart-traffic'), [
      { key: 'msgRate', label: 'Mensajes/m', color: '#a78bfa' },
      { key: 'cmdRate', label: 'Comandos/m', color: '#38bdf8' },
    ]);
  }

  function renderDashboard() {
    const d = state.dashboard;
    if (!d) return `<div class="card">Cargando estado de SHADOW…</div>`;
    const st = d.status || {};
    const tel = st.telemetry || {};
    const wa = st.whatsapp || {};
    const prov = st.providers || {};

    return `
      <div class="grid-kpi">
        <div class="card">
          <div class="kpi-sub">Estado WhatsApp</div>
          <div class="kpi-val">${wa.connected ? 'Conectado' : 'Desconectado'}</div>
          <div class="kpi-sub">${wa.connected ? `+${esc(wa.phoneNumber || 'vinculado')}` : `Reintentos: ${esc(wa.reconnectAttempts || 0)}`}</div>
        </div>
        <div class="card">
          <div class="kpi-sub">Actividad SHADOW</div>
          <div class="kpi-val">${esc(fmtDuration(st.shadow?.uptimeSec))}</div>
          <div class="kpi-sub">Node ${esc(st.shadow?.nodeVersion || '')} · Prefijo <code>${esc(st.shadow?.prefix || '#')}</code></div>
        </div>
        <div class="card">
          <div class="kpi-sub">CPU y RAM</div>
          <div class="kpi-val">${esc(tel.cpu?.processPercent ?? 0)}% CPU</div>
          <div class="kpi-sub">RSS ${esc(fmtBytes(tel.memory?.rssBytes))} · Sist. ${esc(tel.memory?.systemUsedPercent ?? 0)}%</div>
        </div>
        <div class="card">
          <div class="kpi-sub">Disco y Event Loop</div>
          <div class="kpi-val">${esc(tel.disk?.available ? fmtBytes(tel.disk.freeBytes) : 'N/D')} libre</div>
          <div class="kpi-sub">Lag p95: ${esc(tel.eventLoop?.lagP95Ms ?? 0)} ms · ELU ${esc(tel.eventLoop?.utilization ?? 0)}%</div>
        </div>
        <div class="card">
          <div class="kpi-sub">Tráfico y Totales</div>
          <div class="kpi-val">${esc(tel.totals?.messages ?? 0)} msgs</div>
          <div class="kpi-sub">${esc(tel.totals?.commands ?? 0)} comandos · ${esc(state.groups.length)} grupos · ${esc(state.contacts.total)} contactos</div>
        </div>
        <div class="card">
          <div class="kpi-sub">Proveedores</div>
          <div class="kpi-val">${esc(prov.ai || 'groq')} / ${esc(prov.downloads || 'wakafy')}</div>
          <div class="kpi-sub">Groq: ${prov.groqConfigured ? 'Listo' : 'Pendiente'} · Wakafy: ${prov.wakafyConfigured ? 'Clave propia' : 'Acceso compartido'}</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-title"><span>Recursos en tiempo real (CPU / RAM / Event Loop)</span><span class="badge info">WS Live</span></div>
          <div class="chart-box"><canvas id="chart-resources"></canvas></div>
        </div>
        <div class="card">
          <div class="card-title"><span>Tráfico por minuto</span><span class="badge info">${esc(tel.rates?.messagesPerMin ?? 0)} msg/min</span></div>
          <div class="chart-box"><canvas id="chart-traffic"></canvas></div>
        </div>
      </div>

      ${d.diagnostics?.length ? `
        <div class="card">
          <div class="card-title"><span>Diagnóstico automático del sistema</span><span class="badge warn">${d.diagnostics.length} avisos</span></div>
          <div class="stack-sm">
            ${d.diagnostics.map(item => `
              <div class="alert ${item.severity === 'error' ? 'alert-error' : 'alert-info'}">
                <strong>${esc(item.title)}</strong> — ${esc(item.suggestion)}
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <div class="grid-2">
        <div class="card">
          <div class="card-title"><span>Actividad reciente</span><span class="badge">${d.recentActivity?.length || 0}</span></div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Comando</th><th>Módulo</th><th>Duración</th><th>Estado</th></tr></thead>
              <tbody>
                ${(d.recentActivity || []).slice(0, 8).map(a => `
                  <tr>
                    <td><code>${esc(a.command)}</code></td>
                    <td>${esc(a.module)}</td>
                    <td>${esc(a.durationMs)} ms</td>
                    <td><span class="badge ${a.ok ? 'ok' : 'danger'}">${a.ok ? 'OK' : 'Error'}</span></td>
                  </tr>
                `).join('') || '<tr><td colspan="4" class="muted">Sin comandos ejecutados en esta sesión.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-title"><span>Errores y descargas recientes</span><span class="badge">${(d.recentErrors?.length || 0)} err</span></div>
          <div class="stack-sm">
            ${(d.recentErrors || []).slice(0, 5).map(e => `
              <div class="row-between list-sep">
                <div>
                  <strong>[${esc(e.module)}]</strong> ${esc(e.message)}
                  <div class="muted text-xs">${esc(fmtDate(e.last_seen_at))} · ${esc(e.count)}×</div>
                </div>
                <span class="badge ${e.status === 'resolved' ? 'ok' : 'danger'}">${esc(e.status)}</span>
              </div>
            `).join('') || '<div class="muted">No hay errores registrados.</div>'}
          </div>
        </div>
      </div>
    `;
  }

  function renderPerformance() {
    const t = state.telemetry;
    if (!t) return `<div class="card">Cargando telemetría…</div>`;
    const s = t.metrics?.summary || {};
    return `
      <div class="grid-kpi">
        <div class="card"><div class="kpi-sub">Muestras totales</div><div class="kpi-val">${esc(s.count || 0)}</div><div class="kpi-sub">OK: ${esc(s.okCount || 0)} · Errores: ${esc(s.errorCount || 0)}</div></div>
        <div class="card"><div class="kpi-sub">Latencia promedio</div><div class="kpi-val">${esc(s.avgMs || 0)} ms</div><div class="kpi-sub">Mín: ${esc(s.minMs || 0)} ms · Máx: ${esc(s.maxMs || 0)} ms</div></div>
        <div class="card"><div class="kpi-sub">Mediana (p50)</div><div class="kpi-val">${esc(s.p50Ms || 0)} ms</div><div class="kpi-sub">Percentil 50</div></div>
        <div class="card"><div class="kpi-sub">Percentiles altos</div><div class="kpi-val">${esc(s.p95Ms || 0)} ms</div><div class="kpi-sub">p95 · p99: ${esc(s.p99Ms || 0)} ms</div></div>
      </div>

      <div class="card">
        <div class="card-title"><span>Alertas de rendimiento</span><span class="badge">${(t.alerts || []).length}</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Regla</th><th>Mensaje</th><th>Valor</th><th>Estado</th><th>Acción</th></tr></thead>
            <tbody>
              ${(t.alerts || []).map(a => `
                <tr>
                  <td><code>${esc(a.rule)}</code></td>
                  <td>${esc(a.message)}</td>
                  <td>${esc(a.value ?? '—')} / ${esc(a.threshold ?? '—')}</td>
                  <td><span class="badge ${a.status === 'active' ? 'danger' : 'ok'}">${esc(a.status)}</span></td>
                  <td>${a.status === 'active' ? `<button class="btn btn-sm" data-ack-alert="${esc(a.id)}">Reconocer</button>` : '—'}</td>
                </tr>
              `).join('') || '<tr><td colspan="5" class="muted">Sin alertas registradas.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-title"><span>Mediciones recientes</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Tipo</th><th>Operación</th><th>Módulo</th><th>Duración</th><th>Resultado</th><th>Fecha</th></tr></thead>
            <tbody>
              ${(t.metrics?.samples || []).slice(0, 40).map(m => `
                <tr>
                  <td>${esc(m.kind)}</td>
                  <td><code>${esc(m.name)}</code></td>
                  <td>${esc(m.module || '—')}</td>
                  <td>${esc(Number(m.duration_ms || 0).toFixed(1))} ms</td>
                  <td><span class="badge ${m.ok ? 'ok' : 'danger'}">${m.ok ? 'OK' : 'Fallo'}</span></td>
                  <td>${esc(fmtDate(m.created_at))}</td>
                </tr>
              `).join('') || '<tr><td colspan="6" class="muted">Aún no hay mediciones registradas.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderGroups() {
    const selected = state.groups.find(g => g.jid === state.selectedGroupJid) || state.groups[0];
    const cfg = state.selectedGroupConfig;
    const ov = cfg?.override || {};
    const eff = cfg?.effective || {};

    return `
      <div class="grid-2">
        <div class="card">
          <div class="card-title">
            <span>Grupos disponibles (${state.groups.length})</span>
            <button class="btn btn-sm" id="groups-refresh-photos">Cargar fotos</button>
          </div>
          <div class="stack-sm">
            ${state.groups.map(g => {
              const photo = safePhotoUrl(g.photoUrl);
              return `
              <button type="button" class="search-item ${selected?.jid === g.jid ? 'active' : ''}" data-select-group="${esc(g.jid)}">
                <div class="row">
                  ${photo ? `<img class="group-avatar" src="${esc(photo)}" alt="" />` : `<div class="group-avatar">${esc((g.name || 'G')[0].toUpperCase())}</div>`}
                  <div>
                    <strong>${esc(g.name)}</strong>
                    <div class="muted mono">${esc(g.jid)}</div>
                  </div>
                </div>
                <div class="row">
                  <span class="badge">${esc(g.participantCount)} part.</span>
                  <span class="badge ${g.blocked ? 'danger' : g.botAllowed ? 'ok' : 'warn'}">${g.blocked ? 'Bloqueado' : g.botAllowed ? 'Activo' : 'Restringido'}</span>
                </div>
              </button>
            `;
            }).join('') || '<div class="muted">No hay grupos visibles aún. Conecta WhatsApp para listar los grupos activos.</div>'}
          </div>
        </div>

        <div class="card">
          ${selected ? `
            <div class="card-title">
              <span>${esc(selected.name)}</span>
              <div class="row">
                <span class="badge info">Rol: ${esc(selected.role)}</span>
                <button class="btn btn-sm" data-refresh-group="${esc(selected.jid)}">Refrescar</button>
              </div>
            </div>
            <p class="muted mono">${esc(selected.jid)} · ${esc(selected.participantCount)} participantes · ${esc(selected.adminCount)} administradores</p>
            <form id="group-override-form" class="stack-md">
              <div class="grid-2">
                <div class="field">
                  <label>Prefijo independiente (vacío = heredar <code>${esc(cfg?.global?.prefix || '#')}</code>)</label>
                  <input name="prefix" value="${esc(ov.prefix || '')}" placeholder="Ej: !" maxlength="4" />
                </div>
                <div class="field">
                  <label>Proveedor IA del grupo</label>
                  <select name="aiProvider">
                    <option value="">Heredar global (${esc(cfg?.global?.providers?.ai || 'groq')})</option>
                    <option value="groq" ${ov.providers?.ai === 'groq' ? 'selected' : ''}>groq</option>
                    <option value="wakafy" ${ov.providers?.ai === 'wakafy' ? 'selected' : ''}>wakafy</option>
                    <option value="openai-compatible" ${ov.providers?.ai === 'openai-compatible' ? 'selected' : ''}>openai-compatible</option>
                  </select>
                </div>
              </div>

              <div class="row">
                <label class="toggle-pill"><input type="checkbox" name="blocked" ${ov.blocked ? 'checked' : ''} /> Bloquear grupo</label>
                <label class="toggle-pill"><input type="checkbox" name="rateLimit" ${eff.rateLimit ? 'checked' : ''} /> Rate-limit estricto</label>
              </div>

              <div>
                <label>Módulos independientes del grupo</label>
                <div class="row">
                  ${['stickers', 'utilities', 'downloads', 'ai', 'hd', 'groups', 'purga'].map(mod => `
                    <label class="toggle-pill">
                      <input type="checkbox" name="mod_${mod}" ${eff.modules?.[mod] ? 'checked' : ''} />
                      ${esc(mod)}
                    </label>
                  `).join('')}
                </div>
              </div>

              <div>
                <label>Herramientas del grupo</label>
                <div class="row">
                  ${['welcome', 'goodbye', 'antilink', 'antidelete', 'hidetag', 'kick', 'add', 'promote', 'demote'].map(tool => `
                    <label class="toggle-pill">
                      <input type="checkbox" name="tool_${tool}" ${eff.tools?.[tool] ? 'checked' : ''} />
                      ${esc(tool)}
                    </label>
                  `).join('')}
                </div>
              </div>

              <div class="field">
                <label>Mensaje de bienvenida personalizado ({participant}, {group})</label>
                <input name="welcomeMessage" value="${esc(eff.tools?.welcomeMessage || ov.welcomeMessage || '')}" />
              </div>
              <div class="field">
                <label>Mensaje de despedida personalizado</label>
                <input name="goodbyeMessage" value="${esc(eff.tools?.goodbyeMessage || ov.goodbyeMessage || '')}" />
              </div>
              <div class="row-between">
                <button type="button" class="btn btn-danger btn-sm" id="reset-group-btn">Restablecer herencia global</button>
                <button type="submit" class="btn btn-primary">Guardar grupo</button>
              </div>
            </form>
          ` : '<div class="muted">Selecciona un grupo para administrarlo.</div>'}
        </div>
      </div>
    `;
  }

  function renderContacts() {
    return `
      <div class="card stack-md">
        <div class="row-between">
          <div class="row flex-1">
            <input id="contacts-search" class="max-w-340" type="search" placeholder="Buscar por nombre, número, JID o LID…" />
            <select id="contacts-group-filter" class="max-w-260">
              <option value="">Todos los grupos compartidos</option>
              ${state.groups.map(g => `<option value="${esc(g.jid)}">${esc(g.name)}</option>`).join('')}
            </select>
          </div>
          <span class="badge info">${esc(state.contacts.total)} contactos</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Nombre</th><th>Número / LID</th><th>JID</th><th>Grupos</th><th>Actividad</th><th>Última vista</th></tr></thead>
            <tbody>
              ${(state.contacts.items || []).map(c => `
                <tr>
                  <td><strong>${esc(c.name || 'Sin nombre')}</strong></td>
                  <td class="mono">${esc(c.phone || c.lid || '—')}</td>
                  <td class="mono">${esc(c.jid)}</td>
                  <td>${esc(c.groups?.length || 0)}</td>
                  <td>${esc(c.messageCount)} msgs / ${esc(c.commandCount)} cmds</td>
                  <td>${esc(fmtDate(c.lastSeenAt))}</td>
                </tr>
              `).join('') || '<tr><td colspan="6" class="muted">Sin contactos registrados todavía.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderPermissions() {
    const p = state.permissions;
    if (!p) return `<div class="card">Cargando permisos…</div>`;
    return `
      <div class="grid-2">
        <div class="card stack-md">
          <div class="card-title"><span>Administradores del bot y Acceso general</span><span class="badge ok">Propietario único configurado: ${p.ownerConfigured ? 'Sí' : 'No'}</span></div>
          <div class="row">
            <label class="toggle-pill"><input type="checkbox" id="perm-groups-enabled" ${p.groupsEnabled ? 'checked' : ''} /> Responder en grupos</label>
            <label class="toggle-pill"><input type="checkbox" id="perm-private-enabled" ${p.privateEnabled ? 'checked' : ''} /> Responder en chats privados</label>
          </div>
          <form id="add-bot-admin-form" class="row">
            <input name="number" class="flex-1" placeholder="Número admin del bot (ej: 573001112233)" required />
            <button type="submit" class="btn btn-primary btn-sm">Agregar admin</button>
          </form>
          <div class="stack-sm">
            ${(p.botAdmins || []).map(num => `
              <div class="row-between list-sep-row">
                <span class="mono">+${esc(num)}</span>
                <button class="btn btn-danger btn-sm" data-remove-admin="${esc(num)}">Quitar</button>
              </div>
            `).join('') || '<div class="muted">No hay administradores adicionales del bot.</div>'}
          </div>
        </div>

        <div class="card stack-md">
          <div class="card-title"><span>Grupos permitidos (lista blanca)</span><span class="badge">${(p.allowedGroups || []).length || 'Todos'}</span></div>
          <form id="add-allowed-group-form" class="row">
            <select name="jid" class="flex-1">
              ${state.groups.map(g => `<option value="${esc(g.jid)}">${esc(g.name)} (${esc(g.jid)})</option>`).join('')}
            </select>
            <button type="submit" class="btn btn-primary btn-sm">Permitir</button>
          </form>
          <div class="stack-sm">
            ${(p.allowedGroups || []).map(jid => `
              <div class="row-between list-sep-row">
                <span class="mono">${esc(jid)}</span>
                <button class="btn btn-danger btn-sm" data-remove-allowed="${esc(jid)}">Quitar</button>
              </div>
            `).join('') || '<div class="muted">Sin lista restrictiva: todos los grupos habilitados (salvo bloqueos individuales).</div>'}
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card stack-md">
          <div class="card-title"><span>Permisos por usuario</span></div>
          <form id="user-perm-form" class="row">
            <input name="userId" class="flex-2" placeholder="JID o número (ej: 573001112233@s.whatsapp.net)" required />
            <select name="role" class="flex-1">
              <option value="user">user</option>
              <option value="moderator">moderator</option>
              <option value="bot_admin">bot_admin</option>
            </select>
            <label class="toggle-pill"><input type="checkbox" name="blocked" /> Bloqueado</label>
            <button type="submit" class="btn btn-primary btn-sm">Guardar</button>
          </form>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Usuario</th><th>Rol</th><th>Estado</th></tr></thead>
              <tbody>
                ${(p.users || []).map(u => `
                  <tr>
                    <td class="mono">${esc(u.userId)}</td>
                    <td><span class="badge info">${esc(u.role)}</span></td>
                    <td><span class="badge ${u.blocked ? 'danger' : 'ok'}">${u.blocked ? 'Bloqueado' : 'Activo'}</span></td>
                  </tr>
                `).join('') || '<tr><td colspan="3" class="muted">Sin reglas por usuario configuradas.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card stack-md">
          <div class="card-title"><span>Permisos por comando</span></div>
          <form id="cmd-perm-form" class="row">
            <input name="command" class="flex-1" placeholder="Comando (ej: #ai)" required />
            <input name="scopeJid" class="flex-1" placeholder="Grupo JID o *" value="*" />
            <select name="allowed" class="w-120">
              <option value="true">Permitir</option>
              <option value="false">Bloquear</option>
            </select>
            <button type="submit" class="btn btn-primary btn-sm">Aplicar</button>
          </form>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Comando</th><th>Alcance</th><th>Estado</th></tr></thead>
              <tbody>
                ${(p.commands || []).map(c => `
                  <tr>
                    <td><code>${esc(c.command)}</code></td>
                    <td class="mono">${esc(c.scopeJid)}</td>
                    <td><span class="badge ${c.allowed ? 'ok' : 'danger'}">${c.allowed ? 'Permitido' : 'Bloqueado'}</span></td>
                  </tr>
                `).join('') || '<tr><td colspan="3" class="muted">Sin restricciones personalizadas por comando.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderCommands() {
    const mods = state.modules?.modules || {};
    const notifs = state.modules?.notifications || {};
    return `
      <div class="card stack-md">
        <div class="card-title"><span>Módulos globales</span><span class="badge info">Prefijo global: ${esc(state.prefix)}</span></div>
        <div class="row">
          ${Object.entries(mods).map(([name, on]) => {
            const configurable = ['downloads', 'ai', 'hd', 'groups'].includes(name);
            return `
              <label class="toggle-pill">
                <input type="checkbox" ${on ? 'checked' : ''} ${configurable ? `data-toggle-module="${esc(name)}"` : 'disabled'} />
                <strong>${esc(name)}</strong> ${configurable ? '' : '(base)'}
              </label>
            `;
          }).join('')}
        </div>
        <div>
          <label>Categorías de notificación</label>
          <div class="row">
            ${Object.entries(notifs).map(([cat, on]) => `
              <label class="toggle-pill">
                <input type="checkbox" ${on ? 'checked' : ''} data-toggle-notif="${esc(cat)}" />
                ${esc(cat)}
              </label>
            `).join('')}
          </div>
        </div>
      </div>

      <div class="card stack-md">
        <div class="row-between">
          <div class="card-title no-margin"><span>Comandos y alias registrados (${state.commands.length})</span></div>
          <input id="commands-filter" class="max-w-300" type="search" placeholder="Filtrar comando, módulo o estado…" />
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Comando</th><th>Plugin</th><th>Módulo / Permiso</th><th>Estado</th><th>Alias personalizados</th><th>Acciones</th></tr></thead>
            <tbody>
              ${state.commands.map(c => `
                <tr>
                  <td><code>${esc(c.command)}</code><div class="muted text-xs">${esc(c.description || '')}</div></td>
                  <td class="mono">${esc(c.plugin)}</td>
                  <td><span class="badge">${esc(c.permission)}</span></td>
                  <td><span class="badge ${c.status === 'PROBADO AUTOMÁTICAMENTE' ? 'ok' : c.status === 'NO FUNCIONAL' ? 'danger' : 'info'}">${esc(c.status)}</span></td>
                  <td>${(c.customAliases || []).map(a => `<code>${esc(state.prefix + a)}</code>`).join(', ') || '<span class="muted">—</span>'}</td>
                  <td>
                    <button class="btn btn-sm" data-add-alias="${esc(c.pluginKey || c.plugin)}">+ Alias</button>
                    ${(c.customAliases || []).length ? `<button class="btn btn-sm btn-danger" data-reset-alias="${esc(c.pluginKey || c.plugin)}">Reset</button>` : ''}
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderPurgaAndWakaru() {
    const p = state.purga || {};
    const w = state.wakaru || {};
    const active = p.active;
    return `
      <div class="grid-2">
        <div class="card stack-md">
          <div class="card-title"><span>LA PURGA — Consola operativa</span><span class="badge ${active ? 'danger' : 'ok'}">${active ? `Evento #${active.event.id} ACTIVO` : 'Sin ronda activa'}</span></div>
          <div class="stack-sm">
            <div>Grupo principal: <code class="mono">${esc(p.groups?.principal?.jid || 'Sin vincular')}</code></div>
            <div>Grupo administrativo: <code class="mono">${esc(p.groups?.admin?.jid || 'Sin vincular')}</code></div>
          </div>
          <form id="purga-link-form" class="row">
            <select name="role" class="w-130"><option value="principal">Principal</option><option value="admin">Admin</option></select>
            <select name="jid" class="flex-1">
              ${state.groups.map(g => `<option value="${esc(g.jid)}">${esc(g.name)} (${esc(g.jid)})</option>`).join('')}
            </select>
            <button type="submit" class="btn btn-sm">Vincular grupo</button>
          </form>
          ${active ? `
            <div class="grid-kpi">
              <div class="card"><div class="kpi-sub">Total inicial</div><div class="kpi-val">${esc(active.total)}</div></div>
              <div class="card"><div class="kpi-sub">Salvados</div><div class="kpi-val">${esc(active.saved)}</div></div>
              <div class="card"><div class="kpi-sub">Sin actividad</div><div class="kpi-val">${esc(active.inactive)}</div></div>
              <div class="card"><div class="kpi-sub">Supervivencia</div><div class="kpi-val">${esc(active.survival)}%</div></div>
            </div>
            <p class="muted">${esc(active.quality?.label || '')}</p>
            <div class="row">
              <button class="btn btn-sm" data-purga-notice="public">Aviso público</button>
              <button class="btn btn-sm" data-purga-notice="private">Aviso privado</button>
              <button class="btn btn-danger btn-sm" id="purga-finish-btn">Finalizar antes</button>
              <button class="btn btn-danger btn-sm" id="purga-cancel-btn">Cancelar ronda</button>
            </div>
          ` : `
            <div class="row">
              <button class="btn btn-primary btn-sm" id="purga-start-btn">Iniciar ronda 24 h</button>
            </div>
          `}
        </div>

        <div class="card stack-md">
          <div class="card-title"><span>Integración Wakaru</span><span class="badge info">${esc(w.source || 'Inventario')}</span></div>
          <p class="muted">
            ${w.referenceFound ? 'Repositorio de referencia Wakaru detectado.' : 'Referencia externa Wakaru no presente localmente; mostrando inventario real auditado de BOT-SHADOW.'}
            Los 18 comandos de Wakaru sin equivalente implementado no se simulan ni inventan.
          </p>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Función Wakaru</th><th>Equivalente SHADOW</th><th>Estado</th></tr></thead>
              <tbody>
                ${(w.items || []).slice(0, 20).map(item => `
                  <tr>
                    <td><code>${esc(item.name)}</code></td>
                    <td><code>${esc(item.adaptedCommand || '—')}</code></td>
                    <td><span class="badge ${item.status === 'BLOQUEADO' ? 'warn' : 'ok'}">${esc(item.status)}</span></td>
                  </tr>
                `).join('') || '<tr><td colspan="3" class="muted">Sin datos de referencia Wakaru.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderDownloads() {
    const dl = state.downloads;
    const pr = state.providers || {};
    const ai = pr.ai || {};
    const groq = ai.groq || {};
    const temp = dl.tempStats || { files: 0, bytes: 0 };
    return `
      <div class="grid-2">
        <div class="card stack-md">
          <div class="card-title"><span>Centro de IA y Proveedores</span><span class="badge info">${esc(ai.active || 'groq')}</span></div>
          <form id="providers-form" class="stack-md">
            <div class="grid-2">
              <div class="field">
                <label>Proveedor de IA</label>
                <select name="aiProvider">
                  <option value="groq" ${ai.active === 'groq' ? 'selected' : ''}>groq</option>
                  <option value="wakafy" ${ai.active === 'wakafy' ? 'selected' : ''}>wakafy</option>
                  <option value="openai-compatible" ${ai.active === 'openai-compatible' ? 'selected' : ''}>openai-compatible</option>
                </select>
              </div>
              <div class="field">
                <label>Proveedor de descargas</label>
                <select name="downloadProvider"><option value="wakafy">wakafy</option></select>
              </div>
            </div>
            <div class="grid-2">
              <div class="field">
                <label>GROQ_MODEL actual</label>
                <input id="groq-model-input" name="groqModel" value="${esc(groq.model || '')}" placeholder="Consultar modelos activos…" />
              </div>
              <div class="field">
                <label>GROQ_API_KEY (${esc(groq.apiKeyStatus || 'desconocido')})</label>
                <input name="groqApiKey" type="password" placeholder="Dejar vacío para conservar clave actual" autocomplete="off" />
              </div>
            </div>
            <div class="grid-2">
              <div class="field">
                <label>WAKAFY_API_KEY (${esc(ai.wakafy?.apiKeyStatus || 'compartida')})</label>
                <input name="wakafyApiKey" type="password" placeholder="Dejar vacío para conservar actual" autocomplete="off" />
              </div>
              <div class="field">
                <label>OPENAI_API_KEY (${esc(ai.openaiCompatible?.apiKeyStatus || 'no configurada')})</label>
                <input name="openaiApiKey" type="password" placeholder="Dejar vacío para conservar actual" autocomplete="off" />
              </div>
            </div>
            <div class="row-between">
              <button type="button" class="btn btn-sm" id="fetch-groq-models-btn">Consultar modelos Groq</button>
              <button type="submit" class="btn btn-primary btn-sm">Guardar proveedores (.env seguro)</button>
            </div>
            <div id="groq-models-box" class="hidden"></div>
          </form>
        </div>

        <div class="card stack-md">
          <div class="card-title"><span>Diagnóstico de APIs y Temporales</span></div>
          <div class="row">
            <button class="btn btn-sm" data-test-provider="groq">Probar Groq</button>
            <button class="btn btn-sm" data-test-provider="wakafy">Probar Wakafy</button>
            <button class="btn btn-sm" data-test-provider="iloveimg">Probar iLoveIMG</button>
            <button class="btn btn-sm" data-test-provider="media-tools">Probar FFmpeg / yt-dlp</button>
          </div>
          <div id="provider-test-output" class="muted">Selecciona un proveedor para comprobar conectividad y latencia real.</div>
          <hr class="hr-sep" />
          <div class="row-between">
            <div>
              <strong>Temporales en <code>temp/</code>:</strong> ${esc(temp.files)} archivos (${esc(fmtBytes(temp.bytes))})
              <div class="muted text-sm">Retención automática: ${esc(dl.tempMaxAgeHours || 2)} h</div>
            </div>
            <div class="row">
              <button class="btn btn-sm" id="cleanup-temp-expired-btn">Limpiar expirados</button>
              <button class="btn btn-danger btn-sm" id="cleanup-temp-all-btn">Vaciar ahora</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card stack-md">
        <div class="row-between">
          <div class="card-title no-margin"><span>Historial de descargas (${esc(dl.total)})</span></div>
          <div class="row">
            <input id="dl-search" class="w-220" type="search" placeholder="Buscar canción, URL o título…" />
            <select id="dl-status-filter" class="w-140">
              <option value="">Todos</option>
              <option value="ok">Completadas</option>
              <option value="error">Con error</option>
            </select>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Plataforma</th><th>Consulta / URL</th><th>Título</th><th>Estado</th><th>Tamaño</th><th>Latencia</th><th>Fecha</th></tr></thead>
            <tbody>
              ${(dl.items || []).map(item => `
                <tr>
                  <td>${esc(item.platform)}</td>
                  <td class="mono">${esc(item.query_or_url)}</td>
                  <td>${esc(item.title || item.error_message || '—')}</td>
                  <td><span class="badge ${item.status === 'ok' ? 'ok' : 'danger'}">${esc(item.status)}</span></td>
                  <td>${item.size_bytes ? esc(fmtBytes(item.size_bytes)) : '—'}</td>
                  <td>${item.latency_ms ? `${esc(Math.round(item.latency_ms))} ms` : '—'}</td>
                  <td>${esc(fmtDate(item.created_at))}</td>
                </tr>
              `).join('') || '<tr><td colspan="7" class="muted">Aún no hay descargas registradas.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderErrors() {
    const errs = state.errors;
    const logs = state.logs || { file: 'combined.log', items: [] };
    const diags = state.diagnostics || [];
    return `
      ${diags.length ? `
        <div class="card stack-sm">
          <div class="card-title"><span>Diagnóstico automático</span><span class="badge warn">${diags.length} hallazgos</span></div>
          ${diags.map(d => `<div class="alert ${d.severity === 'error' ? 'alert-error' : 'alert-info'}"><strong>${esc(d.title)}</strong> — ${esc(d.suggestion)}</div>`).join('')}
        </div>
      ` : ''}
      <div class="card stack-md">
        <div class="row-between">
          <div class="row">
            <select id="err-status-filter" class="w-160">
              <option value="">Todos los estados</option>
              <option value="open">Abiertos</option>
              <option value="investigating">En investigación</option>
              <option value="resolved">Resueltos</option>
            </select>
            <select id="err-level-filter" class="w-140">
              <option value="">Todos los niveles</option>
              <option value="error">Error</option>
              <option value="warn">Advertencia</option>
            </select>
          </div>
          <div class="row">
            <button class="btn btn-sm" id="prune-records-btn">Aplicar retención</button>
            <a class="btn btn-sm" href="/api/errors/export" download="shadow-errors.json">Exportar JSON</a>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Nivel</th><th>Módulo</th><th>Mensaje</th><th>Frecuencia</th><th>Estado</th><th>Última vez</th><th>Acción</th></tr></thead>
            <tbody>
              ${(errs.items || []).map(e => `
                <tr>
                  <td><span class="badge ${e.level === 'error' ? 'danger' : 'warn'}">${esc(e.level)}</span></td>
                  <td>${esc(e.module)}</td>
                  <td><strong>${esc(e.error_type)}</strong>: ${esc(e.message)}<div class="muted mono">${esc(e.correlation_id)}</div></td>
                  <td>${esc(e.count)}×</td>
                  <td><span class="badge ${e.status === 'resolved' ? 'ok' : e.status === 'investigating' ? 'warn' : 'danger'}">${esc(e.status)}</span></td>
                  <td>${esc(fmtDate(e.last_seen_at))}</td>
                  <td>
                    <select data-err-status="${esc(e.id)}" class="w-135">
                      <option value="open" ${e.status === 'open' ? 'selected' : ''}>Abierto</option>
                      <option value="investigating" ${e.status === 'investigating' ? 'selected' : ''}>Investigando</option>
                      <option value="resolved" ${e.status === 'resolved' ? 'selected' : ''}>Resuelto</option>
                    </select>
                  </td>
                </tr>
              `).join('') || '<tr><td colspan="7" class="muted">No hay errores registrados con estos filtros.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card stack-md">
        <div class="row-between">
          <div class="card-title no-margin"><span>Registros recientes en archivo (${esc(logs.file)})</span></div>
          <select id="log-file-select" class="w-170">
            <option value="combined" ${logs.file === 'combined.log' ? 'selected' : ''}>combined.log</option>
            <option value="error" ${logs.file === 'error.log' ? 'selected' : ''}>error.log</option>
          </select>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Hora</th><th>Nivel</th><th>Mensaje</th></tr></thead>
            <tbody>
              ${(logs.items || []).slice(0, 40).map(l => `
                <tr>
                  <td class="mono">${esc(l.timestamp || '—')}</td>
                  <td><span class="badge ${l.level === 'error' ? 'danger' : l.level === 'warn' ? 'warn' : 'info'}">${esc(l.level)}</span></td>
                  <td class="mono">${esc(l.message)}</td>
                </tr>
              `).join('') || '<tr><td colspan="3" class="muted">Sin entradas recientes en el archivo de log.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderSettings() {
    const s = state.settings;
    if (!s) return `<div class="card">Cargando configuración…</div>`;
    const p = s.panel || {};
    return `
      <div class="grid-2">
        <div class="card stack-md">
          <div class="card-title"><span>Servidor Web y Red Local (LAN)</span><span class="badge info">Puerto ${esc(p.port)}</span></div>
          <form id="panel-settings-form" class="stack-md">
            <div class="grid-2">
              <div class="field">
                <label>Puerto HTTP/WebSocket (requiere reinicio)</label>
                <input name="port" type="number" min="1024" max="65535" value="${esc(p.port)}" />
              </div>
              <div class="field">
                <label>Retención de errores (días)</label>
                <input name="errorRetentionDays" type="number" min="1" max="365" value="${esc(p.errorRetentionDays)}" />
              </div>
            </div>
            <label class="toggle-pill">
              <input type="checkbox" name="lanEnabled" ${p.lanEnabled ? 'checked' : ''} />
              Habilitar acceso desde otro PC en la misma red local (LAN)
            </label>
            ${(s.lanAddresses || []).length ? `
              <div class="alert alert-info">
                <strong>URLs en red local:</strong><br/>
                ${s.lanAddresses.map(a => `<code>${esc(a.url)}</code> (${esc(a.interface)})`).join('<br/>')}
              </div>
            ` : '<p class="muted">Escuchando solo en <code>127.0.0.1</code> (localhost). Activa LAN solo en redes de confianza.</p>'}
            <button type="submit" class="btn btn-primary">Guardar configuración del panel</button>
          </form>

          <form id="prefix-form" class="row">
            <input name="prefix" class="max-w-120" value="${esc(s.bot?.prefix || '#')}" maxlength="4" />
            <button type="submit" class="btn btn-sm">Cambiar prefijo global</button>
          </form>

          <hr class="hr-sep" />
          <div class="row-between">
            <div>
              <strong>Respaldo e importación de configuración</strong>
              <div class="muted text-sm">Exporta o importa políticas y ajustes (crea respaldo previo automático sin secretos).</div>
            </div>
            <div class="row">
              <a class="btn btn-sm" href="/api/config/export" download="shadow-config.json">Exportar JSON</a>
              <label class="btn btn-sm no-margin pointer">
                Importar JSON
                <input id="config-import-input" type="file" accept="application/json,.json" class="hidden" />
              </label>
            </div>
          </div>
        </div>

        <div class="card stack-md">
          <div class="card-title"><span>Seguridad y Contraseña del Panel</span></div>
          <form id="change-password-form" class="stack-md">
            <div class="field"><label>Contraseña actual</label><input name="currentPassword" type="password" required /></div>
            <div class="field"><label>Nueva contraseña (mínimo 8 caracteres)</label><input name="newPassword" type="password" minlength="8" required /></div>
            <button type="submit" class="btn btn-primary">Actualizar contraseña</button>
          </form>
        </div>
      </div>

      <div class="card stack-md">
        <div class="card-title"><span>Registro de auditoría administrativa</span><span class="badge">${state.audit.length}</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Fecha</th><th>Actor</th><th>Acción</th><th>Objetivo</th><th>IP</th></tr></thead>
            <tbody>
              ${state.audit.map(a => `
                <tr>
                  <td>${esc(fmtDate(a.created_at))}</td>
                  <td>${esc(a.actor)}</td>
                  <td><code>${esc(a.action)}</code></td>
                  <td class="mono">${esc(a.target || '—')}</td>
                  <td class="mono">${esc(a.ip || '—')}</td>
                </tr>
              `).join('') || '<tr><td colspan="5" class="muted">Sin acciones registradas.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderCurrentView() {
    const [title, subtitle] = VIEW_META[state.view] || ['SHADOW', ''];
    $('#view-title').textContent = title;
    $('#view-subtitle').textContent = subtitle;
    document.querySelectorAll('.nav-item').forEach(btn => btn.classList.toggle('active', btn.dataset.view === state.view));

    const container = $('#main-content');
    const renderers = {
      dashboard: renderDashboard,
      performance: renderPerformance,
      groups: renderGroups,
      contacts: renderContacts,
      permissions: renderPermissions,
      commands: renderCommands,
      purga: renderPurgaAndWakaru,
      downloads: renderDownloads,
      errors: renderErrors,
      settings: renderSettings,
    };
    container.innerHTML = (renderers[state.view] || renderDashboard)();
    bindViewEvents();
    if (state.view === 'dashboard') renderDashboardLiveCharts();
  }

  function bindViewEvents() {
    if (state.view === 'performance') {
      document.querySelectorAll('[data-ack-alert]').forEach(btn => {
        btn.onclick = async () => {
          try {
            await api(`/api/alerts/${encodeURIComponent(btn.dataset.ackAlert)}/ack`, { method: 'POST', body: {} });
            toast('Alerta reconocida', 'ok');
            await loadViewData('performance');
          } catch (e) { toast(e.message, 'error'); }
        };
      });
    }

    if (state.view === 'groups') {
      document.querySelectorAll('[data-select-group]').forEach(btn => {
        btn.onclick = async () => {
          state.selectedGroupJid = btn.dataset.selectGroup;
          state.selectedGroupConfig = await api(`/api/groups/${encodeURIComponent(state.selectedGroupJid)}`);
          renderCurrentView();
        };
      });
      $('#groups-refresh-photos')?.addEventListener('click', async () => {
        try {
          const res = await api('/api/groups?photos=1');
          state.groups = res.items || [];
          renderCurrentView();
        } catch (e) { toast(e.message, 'error'); }
      });
      document.querySelector('[data-refresh-group]')?.addEventListener('click', async e => {
        try {
          const jid = e.target.dataset.refreshGroup;
          await api(`/api/groups/${encodeURIComponent(jid)}/refresh`, { method: 'POST', body: {} });
          await loadViewData('groups');
          toast('Metadatos de grupo actualizados', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#reset-group-btn')?.addEventListener('click', async () => {
        const jid = state.selectedGroupJid || state.groups[0]?.jid;
        if (!jid) return;
        if (!(await confirmModal('Restablecer grupo', '¿Eliminar overrides independientes de este grupo y heredar los globales?'))) return;
        try {
          await api(`/api/groups/${encodeURIComponent(jid)}`, { method: 'DELETE' });
          await loadViewData('groups');
          toast('Grupo restablecido a herencia global', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#group-override-form')?.addEventListener('submit', async ev => {
        ev.preventDefault();
        const jid = state.selectedGroupJid || state.groups[0]?.jid;
        if (!jid) return;
        const fd = new FormData(ev.target);
        const modules = {};
        for (const mod of ['stickers', 'utilities', 'downloads', 'ai', 'hd', 'groups', 'purga']) {
          modules[mod] = fd.get(`mod_${mod}`) === 'on';
        }
        const tools = {};
        for (const tool of ['welcome', 'goodbye', 'antilink', 'antidelete', 'hidetag', 'kick', 'add', 'promote', 'demote']) {
          tools[tool] = fd.get(`tool_${tool}`) === 'on';
        }
        const prefixVal = String(fd.get('prefix') || '').trim();
        const aiProv = String(fd.get('aiProvider') || '').trim();
        try {
          await api(`/api/groups/${encodeURIComponent(jid)}`, {
            method: 'PATCH',
            body: {
              prefix: prefixVal || null,
              blocked: fd.get('blocked') === 'on',
              rateLimit: fd.get('rateLimit') === 'on',
              modules,
              tools,
              welcomeMessage: String(fd.get('welcomeMessage') || '').trim() || null,
              goodbyeMessage: String(fd.get('goodbyeMessage') || '').trim() || null,
              providers: aiProv ? { ai: aiProv } : null,
            },
          });
          await loadViewData('groups');
          toast('Configuración del grupo guardada', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
    }

    if (state.view === 'contacts') {
      const reloadContacts = async () => {
        const search = encodeURIComponent($('#contacts-search')?.value || '');
        const group = encodeURIComponent($('#contacts-group-filter')?.value || '');
        state.contacts = await api(`/api/contacts?search=${search}&group=${group}&limit=100`);
        renderCurrentView();
      };
      $('#contacts-search')?.addEventListener('change', reloadContacts);
      $('#contacts-group-filter')?.addEventListener('change', reloadContacts);
    }

    if (state.view === 'permissions') {
      const updateAccessFlag = async (key, value) => {
        await api('/api/permissions/access', { method: 'PATCH', body: { [key]: value } });
        toast('Política actualizada', 'ok');
      };
      $('#perm-groups-enabled')?.addEventListener('change', e => updateAccessFlag('groups', e.target.checked).catch(err => toast(err.message, 'error')));
      $('#perm-private-enabled')?.addEventListener('change', e => updateAccessFlag('private', e.target.checked).catch(err => toast(err.message, 'error')));
      $('#add-bot-admin-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        try {
          await api('/api/permissions/bot-admins', { method: 'POST', body: { number: new FormData(e.target).get('number') } });
          await loadViewData('permissions');
          toast('Administrador agregado', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      document.querySelectorAll('[data-remove-admin]').forEach(btn => {
        btn.onclick = async () => {
          try {
            await api(`/api/permissions/bot-admins/${encodeURIComponent(btn.dataset.removeAdmin)}`, { method: 'DELETE' });
            await loadViewData('permissions');
            toast('Administrador eliminado', 'ok');
          } catch (err) { toast(err.message, 'error'); }
        };
      });
      $('#add-allowed-group-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        try {
          await api('/api/permissions/allowed-groups', { method: 'POST', body: { jid: new FormData(e.target).get('jid') } });
          await loadViewData('permissions');
          toast('Grupo agregado a permitidos', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      document.querySelectorAll('[data-remove-allowed]').forEach(btn => {
        btn.onclick = async () => {
          try {
            await api(`/api/permissions/allowed-groups/${encodeURIComponent(btn.dataset.removeAllowed)}`, { method: 'DELETE' });
            await loadViewData('permissions');
            toast('Grupo removido de la lista', 'ok');
          } catch (err) { toast(err.message, 'error'); }
        };
      });
      $('#user-perm-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api(`/api/permissions/users/${encodeURIComponent(fd.get('userId'))}`, {
            method: 'PUT',
            body: { role: fd.get('role'), blocked: fd.get('blocked') === 'on' },
          });
          await loadViewData('permissions');
          toast('Permiso de usuario guardado', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#cmd-perm-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api('/api/permissions/commands', {
            method: 'PUT',
            body: { command: fd.get('command'), scopeJid: fd.get('scopeJid') || '*', allowed: fd.get('allowed') === 'true' },
          });
          await loadViewData('permissions');
          toast('Permiso de comando actualizado', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
    }

    if (state.view === 'commands') {
      document.querySelectorAll('[data-toggle-module]').forEach(el => {
        el.onchange = async () => {
          try {
            await api(`/api/modules/${encodeURIComponent(el.dataset.toggleModule)}`, { method: 'PATCH', body: { enabled: el.checked } });
            toast(`Módulo ${el.dataset.toggleModule} ${el.checked ? 'activado' : 'desactivado'}`, 'ok');
          } catch (err) {
            el.checked = !el.checked;
            toast(err.message, 'error');
          }
        };
      });
      document.querySelectorAll('[data-toggle-notif]').forEach(el => {
        el.onchange = async () => {
          try {
            await api(`/api/notifications/categories/${encodeURIComponent(el.dataset.toggleNotif)}`, { method: 'PATCH', body: { enabled: el.checked } });
            toast('Categoría de notificación actualizada', 'ok');
          } catch (err) {
            el.checked = !el.checked;
            toast(err.message, 'error');
          }
        };
      });
      document.querySelectorAll('[data-add-alias]').forEach(btn => {
        btn.onclick = async () => {
          const alias = window.prompt(`Nuevo alias (sin prefijo) para ${btn.dataset.addAlias}:`);
          if (!alias) return;
          try {
            await api(`/api/commands/${encodeURIComponent(btn.dataset.addAlias)}/aliases`, { method: 'PUT', body: { alias } });
            await loadViewData('commands');
            toast('Alias agregado', 'ok');
          } catch (err) { toast(err.message, 'error'); }
        };
      });
      document.querySelectorAll('[data-reset-alias]').forEach(btn => {
        btn.onclick = async () => {
          if (!(await confirmModal('Restablecer alias', `¿Eliminar alias personalizados de ${btn.dataset.resetAlias}?`))) return;
          try {
            await api(`/api/commands/${encodeURIComponent(btn.dataset.resetAlias)}/aliases`, { method: 'DELETE' });
            await loadViewData('commands');
            toast('Alias restablecidos', 'ok');
          } catch (err) { toast(err.message, 'error'); }
        };
      });
      $('#commands-filter')?.addEventListener('input', e => {
        const needle = e.target.value.trim().toLowerCase();
        document.querySelectorAll('#main-content tbody tr').forEach(tr => {
          tr.classList.toggle('hidden', needle && !tr.textContent.toLowerCase().includes(needle));
        });
      });
    }

    if (state.view === 'purga') {
      $('#purga-link-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api('/api/purga/link', { method: 'POST', body: { role: fd.get('role'), jid: fd.get('jid') } });
          await loadViewData('purga');
          toast('Grupo de LA PURGA vinculado', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#purga-start-btn')?.addEventListener('click', async () => {
        if (!(await confirmModal('Iniciar LA PURGA', '¿Iniciar una nueva ronda de 24 horas en el grupo principal vinculado?'))) return;
        try {
          await api('/api/purga/start', { method: 'POST', body: {} });
          await loadViewData('purga');
          toast('Evento de LA PURGA iniciado', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      document.querySelectorAll('[data-purga-notice]').forEach(btn => {
        btn.onclick = async () => {
          try {
            await api('/api/purga/notice', { method: 'POST', body: { scope: btn.dataset.purgaNotice } });
            toast('Aviso enviado', 'ok');
          } catch (err) { toast(err.message, 'error'); }
        };
      });
      $('#purga-finish-btn')?.addEventListener('click', async () => {
        if (!(await confirmModal('Finalizar LA PURGA', '¿Confirmas cerrar anticipadamente el evento activo?'))) return;
        try {
          await api('/api/purga/finish', { method: 'POST', body: {} });
          await loadViewData('purga');
          toast('Evento finalizado', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#purga-cancel-btn')?.addEventListener('click', async () => {
        if (!(await confirmModal('Cancelar LA PURGA', '¿Cancelar y archivar la ronda activa?'))) return;
        try {
          await api('/api/purga/cancel', { method: 'POST', body: {} });
          await loadViewData('purga');
          toast('Evento cancelado', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
    }

    if (state.view === 'downloads') {
      $('#providers-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api('/api/providers', {
            method: 'PATCH',
            body: {
              aiProvider: fd.get('aiProvider'),
              downloadProvider: fd.get('downloadProvider'),
              groqModel: String(fd.get('groqModel') || '').trim(),
              groqApiKey: String(fd.get('groqApiKey') || ''),
              wakafyApiKey: String(fd.get('wakafyApiKey') || ''),
              openaiApiKey: String(fd.get('openaiApiKey') || ''),
            },
          });
          await loadViewData('downloads');
          toast('Proveedores actualizados sin sobrescribir secretos no editados', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#fetch-groq-models-btn')?.addEventListener('click', async () => {
        try {
          const res = await api('/api/providers/groq/models');
          const box = $('#groq-models-box');
          box.classList.remove('hidden');
          box.innerHTML = `<label>Modelos activos (${res.models.length})</label><select id="groq-model-picker">${res.models.map(m => `<option value="${esc(m)}" ${m === res.currentModel ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>`;
          $('#groq-model-picker').onchange = ev => { $('#groq-model-input').value = ev.target.value; };
          toast(`Consultados ${res.models.length} modelos de Groq en ${res.latencyMs} ms`, 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      document.querySelectorAll('[data-test-provider]').forEach(btn => {
        btn.onclick = async () => {
          const out = $('#provider-test-output');
          out.textContent = `Probando ${btn.dataset.testProvider}…`;
          try {
            const res = await api('/api/providers/test', { method: 'POST', body: { provider: btn.dataset.testProvider } });
            out.innerHTML = `<span class="badge ${res.ok ? 'ok' : 'danger'}">${res.ok ? 'OK' : 'Error'}</span> ${esc(res.detail || JSON.stringify(res.tools || {}))} (${esc(res.latencyMs)} ms)`;
          } catch (err) {
            out.innerHTML = `<span class="badge danger">Fallo</span> ${esc(err.message)}`;
          }
        };
      });
      const runTempClean = async (maxAgeHours) => {
        try {
          const res = await api('/api/downloads/cleanup', { method: 'POST', body: { maxAgeHours } });
          toast(`Eliminados ${res.removed.files} archivos temporales`, 'ok');
          await loadViewData('downloads');
        } catch (err) { toast(err.message, 'error'); }
      };
      $('#cleanup-temp-expired-btn')?.addEventListener('click', () => runTempClean());
      $('#cleanup-temp-all-btn')?.addEventListener('click', async () => {
        if (await confirmModal('Vaciar temporales', '¿Eliminar todos los archivos actuales de temp/?')) await runTempClean(0);
      });
      const reloadDl = async () => {
        const search = encodeURIComponent($('#dl-search')?.value || '');
        const status = encodeURIComponent($('#dl-status-filter')?.value || '');
        state.downloads = await api(`/api/downloads?search=${search}&status=${status}&limit=50`);
        renderCurrentView();
      };
      $('#dl-search')?.addEventListener('change', reloadDl);
      $('#dl-status-filter')?.addEventListener('change', reloadDl);
    }

    if (state.view === 'errors') {
      document.querySelectorAll('[data-err-status]').forEach(sel => {
        sel.onchange = async () => {
          try {
            await api(`/api/errors/${encodeURIComponent(sel.dataset.errStatus)}`, { method: 'PATCH', body: { status: sel.value } });
            toast('Estado del error actualizado', 'ok');
          } catch (err) { toast(err.message, 'error'); }
        };
      });
      const reloadErrors = async () => {
        const st = encodeURIComponent($('#err-status-filter')?.value || '');
        const lv = encodeURIComponent($('#err-level-filter')?.value || '');
        state.errors = await api(`/api/errors?status=${st}&level=${lv}&limit=100`);
        renderCurrentView();
      };
      $('#err-status-filter')?.addEventListener('change', reloadErrors);
      $('#err-level-filter')?.addEventListener('change', reloadErrors);
      $('#prune-records-btn')?.addEventListener('click', async () => {
        try {
          await api('/api/errors/prune', { method: 'POST', body: {} });
          toast('Poda por retención aplicada', 'ok');
          await loadViewData('errors');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#log-file-select')?.addEventListener('change', async e => {
        state.logs = await api(`/api/logs/recent?file=${encodeURIComponent(e.target.value)}`);
        renderCurrentView();
      });
    }

    if (state.view === 'settings') {
      $('#panel-settings-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const res = await api('/api/settings', {
            method: 'PATCH',
            body: {
              port: Number(fd.get('port')),
              errorRetentionDays: Number(fd.get('errorRetentionDays')),
              lanEnabled: fd.get('lanEnabled') === 'on',
            },
          });
          await loadViewData('settings');
          toast(res.restartRequired ? 'Configuración guardada. Reinicia SHADOW para aplicar puerto/LAN.' : 'Configuración guardada', 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#prefix-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        try {
          const prefix = String(new FormData(e.target).get('prefix') || '').trim();
          await api('/api/settings/prefix', { method: 'PATCH', body: { prefix } });
          await loadViewData('settings');
          toast(`Prefijo global actualizado a ${prefix}`, 'ok');
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#config-import-input')?.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const bundle = JSON.parse(text);
          if (!(await confirmModal('Importar configuración', 'Se creará un respaldo previo automático antes de aplicar la configuración importada. ¿Continuar?'))) {
            e.target.value = '';
            return;
          }
          await api('/api/config/import', { method: 'POST', body: bundle });
          await loadViewData('settings');
          toast('Configuración importada correctamente', 'ok');
        } catch (err) {
          toast(`No se pudo importar: ${err.message}`, 'error');
        } finally {
          e.target.value = '';
        }
      });
      $('#change-password-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api('/api/auth/password', {
            method: 'POST',
            body: { currentPassword: fd.get('currentPassword'), newPassword: fd.get('newPassword') },
          });
          toast('Contraseña actualizada. Inicia sesión nuevamente.', 'ok');
          state.session = null;
          closeWs();
          showLogin();
        } catch (err) { toast(err.message, 'error'); }
      });
    }
  }

  async function loadViewData(view) {
    try {
      if (view === 'dashboard') {
        const [dash, groups, contacts] = await Promise.all([
          api('/api/dashboard'),
          api('/api/groups'),
          api('/api/contacts?limit=1'),
        ]);
        state.dashboard = dash;
        state.groups = groups.items || [];
        state.contacts = contacts;
        pushTelemetryPoint(dash.status?.telemetry);
      } else if (view === 'performance') {
        state.telemetry = await api('/api/telemetry');
      } else if (view === 'groups') {
        const res = await api('/api/groups');
        state.groups = res.items || [];
        const targetJid = state.selectedGroupJid && state.groups.some(g => g.jid === state.selectedGroupJid)
          ? state.selectedGroupJid
          : state.groups[0]?.jid;
        if (targetJid) {
          state.selectedGroupJid = targetJid;
          state.selectedGroupConfig = await api(`/api/groups/${encodeURIComponent(targetJid)}`);
        }
      } else if (view === 'contacts') {
        const [contacts, groups] = await Promise.all([api('/api/contacts?limit=100'), api('/api/groups')]);
        state.contacts = contacts;
        state.groups = groups.items || [];
      } else if (view === 'permissions') {
        const [perms, groups] = await Promise.all([api('/api/permissions'), api('/api/groups')]);
        state.permissions = perms;
        state.groups = groups.items || [];
      } else if (view === 'commands') {
        const [mods, cmds] = await Promise.all([api('/api/modules'), api('/api/commands')]);
        state.modules = mods;
        state.prefix = cmds.prefix || '#';
        state.commands = cmds.items || [];
      } else if (view === 'purga') {
        const [purga, wakaru, groups] = await Promise.all([api('/api/purga'), api('/api/wakaru'), api('/api/groups')]);
        state.purga = purga;
        state.wakaru = wakaru;
        state.groups = groups.items || [];
      } else if (view === 'downloads') {
        const [dl, providers] = await Promise.all([api('/api/downloads?limit=50'), api('/api/providers')]);
        state.downloads = dl;
        state.providers = providers;
      } else if (view === 'errors') {
        const [errs, logs, diags] = await Promise.all([
          api('/api/errors?limit=100'),
          api('/api/logs/recent?file=combined'),
          api('/api/diagnostics'),
        ]);
        state.errors = errs;
        state.logs = logs;
        state.diagnostics = diags.findings || [];
      } else if (view === 'settings') {
        const [settings, audit] = await Promise.all([api('/api/settings'), api('/api/audit?limit=40')]);
        state.settings = settings;
        state.audit = audit.items || [];
      }
      updateHeaderBadges();
      renderCurrentView();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function openGlobalSearch() {
    $('#search-modal').classList.remove('hidden');
    $('#global-search-input').value = '';
    $('#global-search-results').innerHTML = '<div class="muted">Escribe para buscar grupos, comandos, contactos o errores…</div>';
    $('#global-search-input').focus();
  }

  function runGlobalSearch(query) {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    if (q) {
      state.groups.filter(g => `${g.name} ${g.jid}`.toLowerCase().includes(q)).slice(0, 5)
        .forEach(g => out.push({ kind: 'Grupo', label: g.name, sub: g.jid, view: 'groups', jid: g.jid }));
      state.commands.filter(c => `${c.command} ${c.plugin} ${c.description || ''}`.toLowerCase().includes(q)).slice(0, 6)
        .forEach(c => out.push({ kind: 'Comando', label: c.command, sub: c.plugin, view: 'commands' }));
      (state.contacts.items || []).filter(c => `${c.name || ''} ${c.phone || ''} ${c.jid}`.toLowerCase().includes(q)).slice(0, 5)
        .forEach(c => out.push({ kind: 'Contacto', label: c.name || c.phone || c.jid, sub: c.jid, view: 'contacts' }));
    }
    const box = $('#global-search-results');
    box.innerHTML = out.length
      ? out.map((item, idx) => `
          <button type="button" class="search-item" data-search-idx="${idx}">
            <span><strong>[${esc(item.kind)}]</strong> ${esc(item.label)}</span>
            <span class="muted mono">${esc(item.sub)}</span>
          </button>
        `).join('')
      : '<div class="muted">Sin coincidencias rápidas en caché. Abre la sección correspondiente para consultar en BD.</div>';
    box.querySelectorAll('[data-search-idx]').forEach(btn => {
      btn.onclick = () => {
        const item = out[Number(btn.dataset.searchIdx)];
        $('#search-modal').classList.add('hidden');
        if (item.jid) state.selectedGroupJid = item.jid;
        navigate(item.view);
      };
    });
  }

  function navigate(view) {
    state.view = view;
    $('#sidebar').classList.remove('open');
    loadViewData(view);
  }

  async function init() {
    applyTheme(state.theme);

    $('#theme-toggle').onclick = () => applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    $('#sidebar-toggle').onclick = () => $('#sidebar').classList.toggle('open');
    $('#sidebar-close').onclick = () => $('#sidebar').classList.remove('open');
    $('#refresh-btn').onclick = () => loadViewData(state.view);
    $('#global-search-btn').onclick = openGlobalSearch;
    $('#search-close').onclick = () => $('#search-modal').classList.add('hidden');
    $('#global-search-input').oninput = e => runGlobalSearch(e.target.value);
    document.querySelector('[data-jump="settings"]')?.addEventListener('click', () => navigate('settings'));

    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.onclick = () => navigate(btn.dataset.view);
    });

    window.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openGlobalSearch();
      }
      if (e.key === 'Escape') {
        $('#search-modal').classList.add('hidden');
        $('#confirm-modal').classList.add('hidden');
      }
    });

    $('#logout-btn').onclick = async () => {
      try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch {}
      state.session = null;
      closeWs();
      showLogin();
    };

    $('#login-form').onsubmit = async e => {
      e.preventDefault();
      $('#login-error').classList.add('hidden');
      const password = $('#login-password').value;
      try {
        const res = await api('/api/auth/login', { method: 'POST', body: { password } });
        state.session = res;
        $('#login-password').value = '';
        showApp();
        connectWs();
        await loadViewData('dashboard');
      } catch (err) {
        $('#login-error').textContent = err.message;
        $('#login-error').classList.remove('hidden');
      }
    };

    try {
      const session = await api('/api/auth/session');
      state.session = session;
      showApp();
      connectWs();
      await loadViewData('dashboard');
    } catch {
      showLogin();
    }
  }

  init();
})();
