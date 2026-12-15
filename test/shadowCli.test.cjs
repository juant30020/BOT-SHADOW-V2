'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ALLOWED_SETTINGS,
  SECRET_SETTINGS,
  mask,
  dispatch,
} = require('../scripts/shadow-cli');

test('la consola permite solo configuraciones conocidas', () => {
  assert.equal(ALLOWED_SETTINGS.has('GROQ_API_KEY'), true);
  assert.equal(ALLOWED_SETTINGS.has('WAKAFY_API_KEY'), true);
  assert.equal(ALLOWED_SETTINGS.has('OWNER_NUMBERS'), true);
  assert.equal(ALLOWED_SETTINGS.has('NODE_OPTIONS'), false);
  assert.equal(SECRET_SETTINGS.has('GROQ_API_KEY'), true);
  assert.equal(SECRET_SETTINGS.has('GROQ_MODEL'), false);
});

test('mask oculta claves sensibles sin imprimirlas', () => {
  const oldGroq = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'gsk-super-secret-value';
  const result = mask('GROQ_API_KEY');
  delete process.env.GROQ_API_KEY;
  if (oldGroq !== undefined) process.env.GROQ_API_KEY = oldGroq;
  assert.doesNotMatch(result, /gsk-super-secret-value/);
  assert.doesNotMatch(result, /super-secret-value/);
  assert.match(result, /oculta/);
});

test('la consola rechaza claves pasadas como argumentos de CMD', async () => {
  const output = [];
  const log = console.log;
  console.log = value => output.push(String(value));
  try {
    assert.equal(await dispatch(['set', 'GROQ_API_KEY', 'gsk-sensitive-value']), 1);
  } finally {
    console.log = log;
  }
  assert.match(output.join('\n'), /historial de CMD/);
  assert.doesNotMatch(output.join('\n'), /gsk-sensitive-value/);
});
