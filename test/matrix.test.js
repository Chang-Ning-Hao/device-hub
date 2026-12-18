import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as matrix from '../src/matrix.js';
import * as mouse from '../src/aula-sc380.js';
import * as kb from '../src/ctrl87.js';
import { unhex } from './fake-hid.js';

// Byte-exact outputs of the original Python drivers (tools/dump_vectors.py).
const V = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url), 'utf8'));
const hexOf = (bytes) => Buffer.from(bytes).toString('hex');

test('mouse frames and DPI codes match the Python driver', () => {
  for (const [cmd, data, expected] of V.mouse_frames) assert.equal(hexOf(mouse.frame(cmd, unhex(data))), expected);
  for (const [dpi, code] of V.mouse_dpi_codes) assert.equal(mouse.dpiCode(dpi), code);
  assert.equal(hexOf(mouse.dpiData([50, 10000, 10100, 11900, 12000], 4)), V.mouse_frames[6][1]);
});

test('keyboard frames and block edits match the Python driver', () => {
  for (const [cmd, offset, data, length, expected] of V.keyboard_frames) {
    assert.equal(hexOf(kb.frame(cmd, offset, unhex(data), length)), expected);
  }
  const info = unhex('aa bb b0 36 09 20 13 01 04 01 30 02 80 04 01 15 50 04 01 01 04 05 50 04 01 00 04 0c 50 04 00 01 05 0c 10 50 04 01 20'
    + '00'.repeat(32) + '40 00 40 00 01'.replace(/ /g, ''));
  const block = unhex('00 00 01 50 01 01 00 ff 00 00 00 00 01 50 03 01 00 ff 00 00 00 01 50 03 01 00 ff 00 00 00 01 28 02 01 00 ff 00 00'
    + ' 01 00 00 00 01 00 00 00 b4 00 00 b4 00 00 00 00 00 00 00 00 00 01 00 00 00 00');
  const state = new kb.KeyboardState({ block, ...kb.parseDevice(info) });
  for (const [changes, expected] of V.edits) assert.equal(hexOf(kb.editBlock(state, changes)), expected, JSON.stringify(changes));
  assert.equal(hexOf(kb.encodeFrames(state, matrix.preset('彩虹', 16, 12, 3))), V.encode);
});

test('presets match the Python port dot for dot', () => {
  for (const [name, frames] of Object.entries(V.presets)) assert.deepEqual(matrix.preset(name, 16, 12, 32), frames, name);
  for (const [name, frames] of Object.entries(V.presets_small)) assert.deepEqual(matrix.preset(name, 5, 3, 4), frames, name);
});

test('fire has the right shape', () => {
  const frames = matrix.preset('火焰', 16, 12, 32);
  assert.equal(frames.length, 32);
  assert.ok(frames.every((f) => f.length === 192 && f.every((d) => d.every((c) => c >= 0 && c <= 255))));
});

test('JSON files round-trip in the FOCUS LAB format', () => {
  const frames = matrix.preset('愛心', 16, 12, 2);
  assert.equal(matrix.dumpJson('test', frames, 3), V.json);
  assert.deepEqual(matrix.loadJson(V.json, 16, 12, 32), frames);
  const odd = JSON.stringify({ data: ['#f00', 'nope', '', '#00FF00'] });
  assert.deepEqual(matrix.loadJson(odd, 2, 2, 4), [[[255, 0, 0], [0, 0, 0], [0, 0, 0], [0, 255, 0]]]);
  assert.deepEqual(matrix.loadJson(JSON.stringify({ data: [] }), 2, 1, 4), [[[0, 0, 0], [0, 0, 0]]]);
  assert.throws(() => matrix.loadJson('[1]', 2, 2, 4), TypeError);
});

test('shift moves one dot and drops what leaves', () => {
  const R = [255, 0, 0];
  const O = [0, 0, 0];
  const frame = [R, O, O, O, O, R]; // 3 x 2
  assert.deepEqual(matrix.shift(frame, 3, 'right'), [O, R, O, O, O, O]);
  assert.deepEqual(matrix.shift(frame, 3, 'left'), [O, O, O, O, R, O]);
  assert.deepEqual(matrix.shift(frame, 3, 'up'), [O, O, R, O, O, O]);
  assert.deepEqual(matrix.shift(frame, 3, 'down'), [O, O, O, R, O, O]);
});
