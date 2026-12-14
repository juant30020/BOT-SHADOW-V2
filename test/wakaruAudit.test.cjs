'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { scanWakaruCommands, compareWithShadow } = require('../scripts/audit-wakaru-reference');

test('reference inventory reads default command declarations without importing Wakaru runtime', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wakaru-readonly-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const commands = path.join(root, 'src', 'commands', 'downloader');
  fs.mkdirSync(commands, { recursive: true });
  fs.writeFileSync(path.join(commands, 'play.ts'), [
    'export default {',
    "  name: 'play',",
    "  desc: 'Search and download',",
    "  aliases: ['yt', 'song'],",
    '  run: async () => {},',
    '} satisfies Command',
  ].join('\n'));
  fs.writeFileSync(path.join(commands, 'helper.ts'), 'export const helper = true\n');

  const result = scanWakaruCommands(root);
  assert.equal(result.found, true);
  assert.equal(result.commands.length, 1);
  assert.deepEqual(result.commands[0].aliases, ['yt', 'song']);
  assert.equal(result.commands[0].name, 'play');
});

test('reference comparison clearly blocks unsafe code-execution features', () => {
  const [result] = compareWithShadow([{ name: 'eval', aliases: [], file: 'owner/eval.ts', category: 'owner' }], []);
  assert.equal(result.status, 'BLOQUEADO');
  assert.match(result.reason, /código arbitrario/);
});
