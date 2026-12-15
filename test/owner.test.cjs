'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveOwnerCandidates, createOwnerEvaluator } = require('../config/owner');

test('un único propietario se conserva y dos números producen conflicto', () => {
  const unique = resolveOwnerCandidates({
    central: '573208782835',
    env: '573208782835',
    saved: ['573208782835'],
  });
  assert.equal(unique.conflict, false);
  assert.equal(unique.owner, '573208782835');

  const conflict = resolveOwnerCandidates({
    central: '573208782835',
    env: '573000000000',
    saved: ['573208782835'],
  });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.owner, null);
  assert.deepEqual(conflict.candidates, ['573208782835', '573000000000']);
});

test('createOwnerEvaluator evalúa propietario de forma aislada sin alterar configuración viva', () => {
  const guard = createOwnerEvaluator({ env: '573208782835' });
  assert.equal(guard.conflict, false);
  assert.equal(guard.isOwner('573208782835@s.whatsapp.net'), true);
  assert.equal(guard.isOwnerMessage({ participantAlt: '573208782835@s.whatsapp.net' }, '12345@lid'), true);
  assert.equal(guard.isOwnerMessage({}, '573000000000@s.whatsapp.net'), false);
});
