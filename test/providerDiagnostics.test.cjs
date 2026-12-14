'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveWakafyConfig } = require('../services/wakafyClient');
const { redactLabel } = require('../scripts/diagnose-wakafy');

test('el diagnóstico Wakafy no imprime la clave pública ni una clave personal', () => {
  const shared = redactLabel(resolveWakafyConfig({}));
  const personal = redactLabel(resolveWakafyConfig({ WAKAFY_API_KEY: 'test-secret' }));

  assert.equal(shared, 'clave pública compartida');
  assert.equal(personal, 'clave personal configurada');
  assert.doesNotMatch(`${shared} ${personal}`, /@waka:alpha|test-secret/);
});
