'use strict';

// Uso diario de IA por persona y total. Sobrevive a los reinicios y alimenta el panel.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../config/paths');
const { DeferredSaver } = require('../utils/persistence');

const DAYS_KEPT = 14;
const dayKey = at => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

class AiQuota {
  constructor({ file = path.join(DATA_DIR, 'ai-usage.json'), now = () => Date.now(), env = process.env } = {}) {
    this.now = now;
    this.env = env;
    this.days = {};
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data?.days && typeof data.days === 'object') this.days = data.days;
    } catch {}
    this.saver = new DeferredSaver({ file, label: 'el uso de IA', debounceMs: 5000, maxWaitMs: 30_000, serialize: () => JSON.stringify({ version: 1, days: this.days }) });
  }

  limits() {
    const read = name => Math.max(0, Number.parseInt(this.env[name], 10) || 0);
    return { perUser: read('AI_USER_DAILY_LIMIT'), total: read('AI_TOTAL_DAILY_LIMIT') };
  }

  today() {
    const key = dayKey(this.now());
    if (!this.days[key]) {
      this.days[key] = { requests: 0, tokens: 0, users: {} };
      for (const old of Object.keys(this.days).sort().slice(0, -DAYS_KEPT)) delete this.days[old];
    }
    return this.days[key];
  }

  /** null si puede consultar; un texto si alcanzó el límite. El propietario no tiene límite. */
  check(user, { exempt = false } = {}) {
    if (exempt) return null;
    const { perUser, total } = this.limits();
    const day = this.today();
    if (total && day.requests >= total) return 'La IA alcanzó el límite diario del bot. Vuelve a estar disponible mañana.';
    if (perUser && (day.users[user] || 0) >= perUser) return `Ya usaste tus ${perUser} consultas de IA de hoy. Mañana se renuevan.`;
    return null;
  }

  record(user, tokens = 0) {
    const day = this.today();
    day.requests++;
    day.tokens += Number(tokens) || 0;
    day.users[user] = (day.users[user] || 0) + 1;
    this.saver.schedule();
  }

  summary() {
    this.today();
    return {
      limits: this.limits(),
      days: Object.entries(this.days).sort(([a], [b]) => a.localeCompare(b))
        .map(([date, day]) => ({ date, requests: day.requests, tokens: day.tokens, people: Object.keys(day.users).length })),
    };
  }

  close() { this.saver.close(); }
}

const aiQuota = new AiQuota();
module.exports = { AiQuota, aiQuota };
