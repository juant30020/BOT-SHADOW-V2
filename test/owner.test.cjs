'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveOwnerCandidates } = require('../config/owner');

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
