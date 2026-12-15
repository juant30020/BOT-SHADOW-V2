'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { auditCommands } = require('../scripts/audit-commands');

test('automatic audit resolves every registered primary command and alias', () => {
  const { inventory, failures } = auditCommands();

  assert.deepEqual(failures, []);
  assert.ok(inventory.length >= 60);
  assert.ok(inventory.every(item => item.registered && item.handler));
  for (const command of ['#s', '#s+a', '#toimg', '#tomp4', '#menu', '#ayuda', '#purga',
    '#ai', '#play', '#kick', '#prefijo']) {
    assert.ok(inventory.some(item => item.command === command), `missing ${command}`);
  }
  assert.equal(inventory.find(item => item.command === '#ai').status, 'REQUIERE CONFIGURACIÓN');
  assert.equal(inventory.find(item => item.command === '#soundcloud').status, 'PROBADO CON MOCK');
  assert.equal(inventory.find(item => item.command === '#soundcloud').requirements.length, 1);
  assert.equal(inventory.find(item => item.command === '#menu').status, 'PROBADO AUTOMÁTICAMENTE');
  for (const cmd of ['#grupos', '#toimg', '#tomp4', '#s-name', '#recortar']) {
    assert.equal(inventory.find(item => item.command === cmd).status, 'PROBADO AUTOMÁTICAMENTE', cmd);
  }
});
