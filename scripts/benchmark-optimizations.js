'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');
const { PurgaStore } = require('../purga/store');
const { loadMemory, saveMemory, flushMemory, memoryKey } = require('../plugins/ai');

async function benchPurgaBurst(count = 150) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-bench-purga-'));
  try {
    const store = new PurgaStore(path.join(root, 'purga.sqlite'));
    await store.open();
    const participants = Array.from({ length: 50 }, (_, i) => ({
      id: `57300000${String(i).padStart(4, '0')}@s.whatsapp.net`,
      admin: i === 0,
    }));
    const event = store.createEvent({
      principalJid: '111@g.us',
      adminJid: '222@g.us',
      owner: '573000000000',
      startedAt: 1_000_000,
      endsAt: 1_000_000 + 86_400_000,
      participants,
    });

    const t0 = performance.now();
    for (let i = 0; i < count; i++) {
      const p = participants[i % participants.length];
      store.markActivity(event.id, p.id, `msg-${i}`, 1_000_100 + i, 'live');
    }
    if (typeof store.flush === 'function') store.flush();
    const elapsedMs = performance.now() - t0;
    const summary = store.summary(event.id);
    if (typeof store.close === 'function') store.close();
    return { count, elapsedMs: Number(elapsedMs.toFixed(2)), saved: Number(summary.saved) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function benchAiMemory(iterations = 100) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-bench-ai-'));
  try {
    const file = path.join(root, 'ai-memory.json');
    const seed = {};
    for (let i = 0; i < 60; i++) {
      seed[memoryKey('group@g.us', `user-${i}`)] = [
        { role: 'user', content: 'Pregunta de prueba '.repeat(6) },
        { role: 'assistant', content: 'Respuesta de prueba '.repeat(8) },
      ];
    }
    saveMemory(seed, file);

    const t0 = performance.now();
    for (let i = 0; i < iterations; i++) {
      const mem = loadMemory(file);
      const k = memoryKey('group@g.us', `user-${i % 60}`);
      mem[k] = [...(mem[k] || []), { role: 'user', content: `hola ${i}` }].slice(-12);
      saveMemory(mem, file, { immediate: false });
    }
    flushMemory();
    const elapsedMs = performance.now() - t0;
    return { iterations, elapsedMs: Number(elapsedMs.toFixed(2)) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function main() {
  const purga = await benchPurgaBurst(150);
  const ai = benchAiMemory(100);
  console.log(JSON.stringify({
    measuredAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    purga,
    ai,
  }, null, 2));
}

if (require.main === module) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { benchPurgaBurst, benchAiMemory };
