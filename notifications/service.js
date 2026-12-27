'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { integrationStore } = require('../config/integration');
const { OWNERS } = require('../config/owner');
const { NOTIFICATIONS_FILE } = require('../config/paths');
const { groupDataStore } = require('../services/groupDataStore');
const { categoryLabel } = require('../core/dialogService');
const { commandRegistry } = require('../core/commandRegistry');
const { groupLabel } = require('../utils/groupCache');
const logger = require('../utils/logger');

const CATEGORIES = ['errors', 'purga', 'connection', 'security', 'activity', 'downloads'];
const CATEGORY_ICONS = { errors: '❌', connection: '📶', security: '🛡️', activity: '📋', downloads: '⬇️', purga: '🌑' };
const count = (total, name) => `${total} ${name}${Number(total) === 1 ? '' : 's'}`;
const MAX_HISTORY = 100;
const MAX_TEXT = 3000;
const MAX_QUEUE = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const ADMIN_TIPS = [
  'Consejo: `#admin estado` resume denuncias, silencios y bloqueos.',
  'Consejo: revisa las denuncias con `#admin denuncias` y ciérralas con `#admin resolver`.',
  'Consejo: `#comandos-admin` muestra todo lo que puedes hacer desde este grupo.',
];

function redact(text, max = MAX_TEXT) {
  return String(text || '')
    .replace(/\b((?:set-)?cookie\s*[:=])[^\r\n]*/gi, '$1[redacted]')
    .replace(/((?:api[\s_-]?key|access[_-]?token|key|token|password|authorization|secret)\s*[:=]\s*)(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[redacted]')
    .replace(/([?&](?:api[_-]?key|key|access[_-]?token|token|password|signature|auth|cookie|secret)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .slice(0, max);
}

const MAX_ORIGINS = 5;

function createNotificationCenter({
  file = NOTIFICATIONS_FILE,
  clock = Date.now,
  store = integrationStore,
  dataStore = groupDataStore,
} = {}) {
  let state = { queue: [], history: [], lastSentAt: 0, lastAdminDigestAt: 0, lastAdminWeeklyAt: 0 };
  let socket = null;
  let draining = null;
  let timer = null;
  let adminDigestTimer = null;
  let adminDigestRun = null;

  function persist() {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
      fs.renameSync(temporary, file);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch {}
      throw new Error(`No se pudo guardar la cola de notificaciones: ${error.message}`, { cause: error });
    }
  }

  function load() {
    try {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!loaded || !Array.isArray(loaded.queue) || !Array.isArray(loaded.history)) {
        throw new TypeError('Formato de cola de notificaciones inválido.');
      }
      state = {
        queue: loaded.queue,
        history: loaded.history.slice(-MAX_HISTORY),
        lastSentAt: Number(loaded.lastSentAt) || 0,
        lastAdminDigestAt: Number(loaded.lastAdminDigestAt) || 0,
        lastAdminWeeklyAt: Number(loaded.lastAdminWeeklyAt) || 0,
      };
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw new Error(`No se pudo cargar la cola de notificaciones: ${error.message}`, { cause: error });
    }
  }

  function remember(item, status) {
    state.history.push({
      id: item.id,
      category: item.category,
      text: item.text,
      dedupeKey: item.dedupeKey,
      status,
      at: clock(),
      count: item.count || 1,
    });
    state.history = state.history.slice(-MAX_HISTORY);
  }

  function schedule(delay = 0) {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      drain().catch(error => logger.error(`[notifications] ${error.message}`));
    }, delay);
    timer.unref?.();
  }

  function scheduleAdminDigest(delay) {
    if (adminDigestTimer) clearTimeout(adminDigestTimer);
    adminDigestTimer = null;
    const config = store.get();
    if (!socket || !config.groups.admin || !config.notificationCategories.activity) return;
    adminDigestTimer = setTimeout(() => {
      adminDigestTimer = null;
      runAdminDigest().catch(error => {
        logger.error(`[notifications] No se pudo enviar el resumen administrativo: ${error.message}`);
        scheduleAdminDigest(60 * 60 * 1000);
      });
    }, Math.max(0, delay));
    adminDigestTimer.unref?.();
  }

  async function runAdminDigest() {
    if (adminDigestRun) return adminDigestRun;
    if (!socket || !store.get().groups.admin) return;
    adminDigestRun = (async () => {
      const config = store.get();
      const now = clock();
      if (!config.notificationCategories.activity) return;
      if (!state.lastAdminDigestAt) state.lastAdminDigestAt = now;
      if (!state.lastAdminWeeklyAt) state.lastAdminWeeklyAt = now;
      const dailyDue = now - state.lastAdminDigestAt >= DAY_MS;
      const weeklyDue = now - state.lastAdminWeeklyAt >= WEEK_MS;
      if (!dailyDue && !weeklyDue) {
        persist();
        scheduleAdminDigest(Math.min(
          DAY_MS - (now - state.lastAdminDigestAt),
          WEEK_MS - (now - state.lastAdminWeeklyAt),
        ));
        return;
      }

      const primary = config.groups.primary;
      const daily = primary ? await dataStore.moderationSummary(primary, now - DAY_MS) : null;
      const weekly = weeklyDue && primary ? await dataStore.moderationSummary(primary, now - WEEK_MS) : null;
      const tip = ADMIN_TIPS[Math.floor(now / DAY_MS) % ADMIN_TIPS.length];
      const lines = [
        '*📋 Resumen de moderación*',
        '',
        `Grupo principal: ${await groupLabel(primary, socket)}`,
        daily
          ? [
            '',
            `*Últimas 24 h: ${count(daily.recentReports, 'denuncia')}, ${count(daily.recentWarnings, 'advertencia')}*`,
            `› Denuncias pendientes: ${daily.openReports}`,
            `› Personas en silencio: ${daily.activeSilences}`,
            `› Bloqueos de comandos: ${daily.activeBans}`,
          ].join('\n')
          : 'Vincula un grupo principal con `#grupo vincular principal` para ver aquí sus datos.',
      ];
      if (weekly) {
        lines.push(
          '',
          `Últimos 7 días: ${count(weekly.recentReports, 'denuncia')} y ${count(weekly.recentWarnings, 'advertencia')}.`,
        );
      }
      lines.push('', tip);
      await socket.sendMessage(config.groups.admin, { text: commandRegistry.localize(lines.join('\n')) });
      if (dailyDue) state.lastAdminDigestAt = now;
      if (weeklyDue) state.lastAdminWeeklyAt = now;
      persist();
      scheduleAdminDigest(Math.min(DAY_MS, WEEK_MS - (now - state.lastAdminWeeklyAt)));
    })();
    try { await adminDigestRun; } finally { adminDigestRun = null; }
  }

  /** Nombre del chat donde ocurrió: el que da WhatsApp o, si no responde, el último guardado. */
  async function originName(chatId) {
    if (!chatId.endsWith('@g.us')) return 'un chat privado';
    const label = await groupLabel(chatId, socket);
    if (!label.startsWith('grupo terminado en ')) return label;
    return (await dataStore.savedSubject?.(chatId).catch(() => null)) || label;
  }

  async function originText(item) {
    if (!item.origins?.length) return '';
    const names = await Promise.all(item.origins.map(originName));
    return `\n\n📍 *Desde:* ${[...new Set(names)].join(', ')}`;
  }

  async function drain() {
    if (draining) return draining;
    if (!socket) return;
    draining = (async () => {
      while (socket && state.queue.length) {
        const config = store.get();
        const item = state.queue[0];
        const ownerNumber = String(config.identity?.ownerNumber || OWNERS[0] || '').replace(/\D/g, '');
        const target = item.category === 'errors'
          ? ownerNumber ? `${ownerNumber}@s.whatsapp.net` : null
          : config.groups.admin;
        const sendWait = Math.max(0, state.lastSentAt + 1000 - clock());
        if (sendWait) {
          schedule(sendWait);
          return;
        }
        if (item.nextAt > clock()) {
          schedule(item.nextAt - clock());
          return;
        }
        if (!config.notificationCategories[item.category]) {
          state.queue.shift();
          remember(item, 'disabled');
          persist();
          continue;
        }
        if (!target) {
          if (item.category !== 'errors') return;
          state.queue.shift();
          remember(item, 'failed-no-owner');
          persist();
          logger.error('[notifications] No se pudo entregar un error: configura el número del owner.');
          continue;
        }
        try {
          await socket.sendMessage(target, {
            text: `*${CATEGORY_ICONS[item.category] || '🔔'} SHADOW · ${categoryLabel(item.category)}*${item.count > 1 ? ` (${item.count} veces)` : ''}\n\n${commandRegistry.localize(item.text)}${await originText(item)}`,
          });
          if (state.queue[0]?.id === item.id) state.queue.shift();
          state.lastSentAt = clock();
          remember(item, 'sent');
          persist();
        } catch (error) {
          item.attempts++;
          item.lastError = redact(error?.message || 'Error de envío');
          item.nextAt = clock() + Math.min(60_000 * (2 ** Math.min(item.attempts, 8)), 60 * 60 * 1000);
          persist();
          schedule(item.nextAt - clock());
          return;
        }
      }
    })();
    try { await draining; } finally { draining = null; }
  }

  load();

  return {
    /** `chatId`: chat donde ocurrió; el aviso dirá su nombre. */
    notify(category, text, { key, chatId } = {}) {
      if (!CATEGORIES.includes(category)) throw new TypeError(`Categoría desconocida: ${category}`);
      const config = store.get();
      if (!config.notificationCategories[category]) return null;
      const safeText = redact(text).trim();
      if (!safeText) throw new TypeError('El texto de la notificación no puede estar vacío.');
      const dedupeKey = key || crypto.createHash('sha256').update(`${category}:${safeText}`).digest('hex');
      const recent = state.history.findLast(item => item.dedupeKey === dedupeKey && clock() - item.at < 5 * 60 * 1000);
      if (recent) return null;
      const existing = state.queue.find(item => item.dedupeKey === dedupeKey);
      if (existing) {
        existing.count++;
        if (chatId && !existing.origins?.includes(chatId) && (existing.origins?.length || 0) < MAX_ORIGINS) {
          existing.origins = [...(existing.origins || []), String(chatId)];
        }
        existing.updatedAt = clock();
        persist();
        schedule();
        return { ...existing };
      }
      const item = {
        id: crypto.randomUUID(),
        category,
        text: safeText,
        dedupeKey,
        createdAt: clock(),
        updatedAt: clock(),
        attempts: 0,
        nextAt: 0,
        count: 1,
        ...(chatId ? { origins: [String(chatId)] } : {}),
      };
      if (state.queue.length >= MAX_QUEUE) {
        remember(item, 'rejected-queue-full');
        persist();
        logger.error('[notifications] Cola llena; evento guardado en historial sin agregar a la cola.');
        return null;
      }
      state.queue.push(item);
      persist();
      schedule();
      return { ...item };
    },
    setSocket(sock) {
      socket = sock || null;
      if (socket) {
        let config = store.get();
        if (config.groups.admin && !config.activityNotificationsConfigured) {
          config = store.update(next => {
            next.notificationCategories.activity = false;
            next.activityNotificationsConfigured = true;
          });
        }
        schedule();
        if (config.groups.admin && config.notificationCategories.activity) {
          const now = clock();
          if (!state.lastAdminDigestAt) state.lastAdminDigestAt = now;
          if (!state.lastAdminWeeklyAt) state.lastAdminWeeklyAt = now;
          persist();
          scheduleAdminDigest(Math.min(
            DAY_MS - (now - state.lastAdminDigestAt),
            WEEK_MS - (now - state.lastAdminWeeklyAt),
          ));
        } else if (adminDigestTimer) {
          clearTimeout(adminDigestTimer);
          adminDigestTimer = null;
        }
      } else if (adminDigestTimer) {
        clearTimeout(adminDigestTimer);
        adminDigestTimer = null;
      }
    },
    async flush() { await drain(); },
    async flushAdminDigest() {
      if (adminDigestTimer) {
        clearTimeout(adminDigestTimer);
        adminDigestTimer = null;
      }
      await runAdminDigest();
    },
    setCategory(category, enabled) {
      if (!CATEGORIES.includes(category) || typeof enabled !== 'boolean') throw new TypeError('Categoría o estado inválido.');
      store.update(config => {
        config.notificationCategories[category] = enabled;
        if (category === 'activity') config.activityNotificationsConfigured = true;
      });
      schedule();
      if (category === 'activity') {
        if (enabled) {
          const now = clock();
          if (!state.lastAdminDigestAt) state.lastAdminDigestAt = now;
          if (!state.lastAdminWeeklyAt) state.lastAdminWeeklyAt = now;
          persist();
          scheduleAdminDigest(Math.min(
            DAY_MS - (now - state.lastAdminDigestAt),
            WEEK_MS - (now - state.lastAdminWeeklyAt),
          ));
        }
        else if (adminDigestTimer) {
          clearTimeout(adminDigestTimer);
          adminDigestTimer = null;
        }
      }
    },
    status() {
      return {
        queued: state.queue.length,
        history: state.history.length,
        categories: { ...store.get().notificationCategories },
        lastAdminDigestAt: state.lastAdminDigestAt,
        lastAdminWeeklyAt: state.lastAdminWeeklyAt,
      };
    },
    history() { return state.history.map(item => ({ ...item })); },
  };
}

const notifications = createNotificationCenter();

module.exports = { CATEGORIES, createNotificationCenter, notifications, redact };
