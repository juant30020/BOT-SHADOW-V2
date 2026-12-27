'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  participantDisplayName,
  parseWarningDetails,
  formatWarning,
} = require('../utils/moderation');

test('los avisos identifican por nombre o teléfono y nunca muestran un LID', () => {
  assert.equal(participantDisplayName({ notify: 'Ana' }), 'Ana');
  assert.equal(participantDisplayName({ id: '12345@lid', phoneNumber: '15551234567' }), '+15551234567');
  assert.equal(participantDisplayName({ id: '12345@lid' }), 'número no disponible');
});

test('la advertencia conserva motivo y mensaje personalizado en un formato mencionable', () => {
  assert.deepEqual(parseWarningDetails('flood | Detente, por favor'), {
    reason: 'flood',
    message: 'Detente, por favor',
  });
  const text = formatWarning({
    targetJid: '15551234567@s.whatsapp.net',
    reason: 'flood',
    message: 'Detente, por favor',
    actor: 'un administrador',
  });
  assert.match(text, /@15551234567/);
  assert.match(text, /Motivo:\* flood/);
  assert.match(text, /Mensaje:\* Detente, por favor/);
  assert.throws(() => parseWarningDetails('flood | '), /mensaje de la advertencia/);
});
