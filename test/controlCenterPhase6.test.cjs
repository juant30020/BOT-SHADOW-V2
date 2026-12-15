'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProviderService } = require('../control-center/providers');
const { createIntegrationStore } = require('../config/integration');
const { runCleanup, getTempStats } = require('../utils/tempCleaner');

test('providerService actualiza configuración conservando secretos no editados en .env', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-p6-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const envFile = path.join(root, '.env');
  fs.writeFileSync(envFile, 'GROQ_API_KEY="gsk_existing_secret_12345"\nWAKAFY_API_KEY="waka_existing"\nGROQ_MODEL="old-model"\n');
  const store = createIntegrationStore(path.join(root, 'integration.json'));
  store.load();

  const env = {
    AI_PROVIDER: 'groq',
    GROQ_API_KEY: 'gsk_existing_secret_12345',
    WAKAFY_API_KEY: 'waka_existing',
    GROQ_MODEL: 'old-model',
  };

  const svc = createProviderService({
    env,
    envFile,
    store,
    fetchImpl: async (url) => {
      const payload = String(url).includes('/models')
        ? { data: [{ id: 'llama-3.3-70b-versatile' }, { id: 'openai/gpt-oss-20b' }] }
        : { display_name: 'Cuenta OK', plan: 'pro' };
      return {
        ok: true,
        status: 200,
        headers: { get: () => '10' },
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      };
    },
  });

  const initial = svc.getState();
  assert.equal(initial.ai.groq.apiKeyConfigured, true);
  assert.doesNotMatch(JSON.stringify(initial), /gsk_existing_secret_12345|waka_existing/);

  const models = await svc.fetchGroqModels();
  assert.deepEqual(models.models, ['llama-3.3-70b-versatile', 'openai/gpt-oss-20b']);

  const updated = svc.updateConfig({
    groqModel: 'openai/gpt-oss-20b',
    groqApiKey: '',
    wakafyApiKey: 'configurada (oculta)',
  });
  assert.equal(updated.ai.groq.model, 'openai/gpt-oss-20b');
  const rawEnv = fs.readFileSync(envFile, 'utf8');
  assert.match(rawEnv, /gsk_existing_secret_12345/);
  assert.match(rawEnv, /waka_existing/);
  assert.match(rawEnv, /GROQ_MODEL="openai\/gpt-oss-20b"/);

  const groqTest = await svc.testConnection('groq');
  assert.equal(groqTest.ok, true);
  const wakafyTest = await svc.testConnection('wakafy');
  assert.equal(wakafyTest.ok, true);
});

test('tempCleaner aplica política de retención configurable y reporta estadísticas', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-cc-tmp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const oldFile = path.join(dir, 'old.tmp');
  const freshFile = path.join(dir, 'fresh.tmp');
  fs.writeFileSync(oldFile, '12345');
  fs.writeFileSync(freshFile, '1234567890');
  const threeHoursAgo = new Date(Date.now() - 3 * 3600_000);
  fs.utimesSync(oldFile, threeHoursAgo, threeHoursAgo);

  assert.equal(getTempStats(dir).files, 2);
  const removed = runCleanup({ dir, maxAgeMs: 2 * 3600_000 });
  assert.equal(removed.files, 1);
  assert.equal(fs.existsSync(oldFile), false);
  assert.equal(fs.existsSync(freshFile), true);
});
