import test from 'node:test';
import assert from 'node:assert/strict';
import * as kb from '../src/ctrl87.js';
import { Ctrl87, KeyboardState } from '../src/ctrl87.js';
import { FakeHID, unhex } from './fake-hid.js';

// Read from the real Ctrl 87 (36B0:2009, firmware 1.13, protocol 4).
const DEVICE_INFO = unhex(
  'aa bb b0 36 09 20 13 01 04 01 30 02 80 04 01 15 50 04 01 01 04 05 50 04 01 00 04 0c 50 04 00 01 05 0c 10 50 04 01 20'
  + ' 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 40 00 40 00 01');
const BLOCK = unhex(
  '00 00 01 50 01 01 00 ff 00 00 00 00 01 50 03 01 00 ff 00 00 00 01 50 03 01 00 ff 00 00 00 01 28 02 01 00 ff 00 00'
  + ' 01 00 00 00 01 00 00 00 b4 00 00 b4 00 00 00 00 00 00 00 00 00 01 00 00 00 00');
// The keyboard's built-in custom picture, a red heart, as one stored RGB565 frame.
const HEART = ['................', '..####....####..', '.######..######.', '.######..######.', '.#######.######.',
  '..############..', '...##########...', '....########....', '.....######.....', '......####......',
  '.......##.......', '................'];
const HEART_FRAME = Uint8Array.from(HEART.join('').split('').flatMap((dot) => (dot === '#' ? [0, 0xf8] : [0, 0])));

/** Answers like the keyboard, with a lighting notice before every reply. */
function fakeKeyboard({ block = BLOCK, acceptWrites = true, lag = 0 } = {}) {
  const k = { block: new Uint8Array(block), reported: new Uint8Array(block), stale: 0, lag };
  k.gif = new Uint8Array(384 * 32);
  k.gif.set(HEART_FRAME);
  k.device = new FakeHID({
    vendorId: kb.VID, productId: kb.PID, collections: [{ usagePage: 0xff60, usage: 0x61, outputReports: [{}] }],
    respond: (data) => {
      const [cmd, offset, length] = [data[1], data[2] | (data[3] << 8), data[4]];
      let payload = [];
      if (cmd === kb.CMD_DEVICE) payload = DEVICE_INFO.subarray(offset, offset + length);
      else if (cmd === kb.CMD_GET) {
        payload = (k.stale ? k.reported : k.block).slice(offset, offset + length);
        if (k.stale && offset + length >= k.block.length) k.stale -= 1;
      } else if (cmd === kb.CMD_SET && acceptWrites) {
        if (!k.stale) [k.reported, k.stale] = [new Uint8Array(k.block), k.lag];
        k.block.set(data.subarray(8, 8 + length), offset);
      } else if (cmd === kb.CMD_BATTERY) payload = [100, 2]; // The real keyboard on its cable.
      else if (cmd === kb.CMD_GET_GIF) payload = k.gif.slice(offset, offset + length);
      else if (cmd === kb.CMD_SET_GIF && acceptWrites) k.gif.set(data.subarray(8, 8 + length), offset);
      const reply = new Uint8Array(64);
      reply.set([0xaa, cmd, data[2], data[3], length, 0, 0, 0x55]);
      reply.set(payload, 8);
      const notice = new Uint8Array(64);
      notice.set([0xaa, 0xfa]);
      return [notice, reply];
    },
  });
  return k;
}

const state = (block = BLOCK, fields = {}) => new KeyboardState({
  state: 'ok', block: new Uint8Array(block), animation: HEART_FRAME, ...kb.parseDevice(DEVICE_INFO), ...fields,
});
const driver = (k, options = {}) => new Ctrl87(k.device, { replyMs: 50, settleMs: 200, settleStepMs: 1, ...options });
const cmds = (k) => k.device.sent.map((f) => f[1]);

test('fixtures have the real sizes', () => {
  assert.equal(DEVICE_INFO.length, kb.DEVICE_SIZE);
  assert.equal(BLOCK.length, kb.BLOCK_SIZE);
});

test('frames match the configurator', () => {
  const request = kb.frame(kb.CMD_GET, 0, [], 56);
  assert.equal(request.length, 64);
  assert.deepEqual([...request.subarray(0, 8)], [0xaa, 0x14, 0, 0, 56, 0, 0, 0]);
  const write = kb.frame(kb.CMD_SET, 0, BLOCK.subarray(0, 56));
  assert.equal(write[4], 56);
  assert.deepEqual(write.subarray(8), BLOCK.subarray(0, 56));
  assert.throws(() => kb.frame(kb.CMD_SET, 0, new Uint8Array(57)), RangeError);
});

test('device info', () => {
  assert.deepEqual(kb.parseDevice(DEVICE_INFO), {
    firmware: '1.13', maxBrightness: 80, maxSpeed: 4, matrixSize: [16, 12],
    matrixMaxBrightness: 80, matrixMaxSpeed: 4, maxFrames: 32,
  });
  const plain = new Uint8Array(DEVICE_INFO);
  plain[31] = 0;
  assert.deepEqual(kb.parseDevice(plain).matrixSize, [0, 0]);
  const other = new Uint8Array(DEVICE_INFO);
  other[4] = 0x02;
  const old = new Uint8Array(DEVICE_INFO);
  old[8] = 3;
  for (const [info, code] of [[other, 'model'], [old, 'protocol'], [DEVICE_INFO.subarray(0, 40), 'model']]) {
    assert.throws(() => kb.parseDevice(info), { code });
  }
});

test('the real block reads like the configurator', () => {
  const v = state();
  assert.deepEqual([v.lightMode, v.brightness, v.speed, v.colorful, v.color], [1, 80, 3, true, [255, 0, 0]]);
  assert.equal(v.polling, 4000);
  assert.deepEqual([v.matrixMode, v.matrixBrightness, v.matrixSpeed, v.matrixColorful, v.matrixColor, v.frameCount, v.frameSize],
    [1, 40, 2, true, [255, 0, 0], 1, 384]);
  assert.deepEqual([kb.NKRO, kb.MAC, kb.WIN_LOCK, kb.SNAP_TAP].map((p) => v.flag(p)), [true, false, false, false]);
  assert.deepEqual([v.seconds(kb.SLEEP), v.seconds(kb.DEEP_SLEEP)], [180, 180]);
});

test('editing changes only the requested bytes', () => {
  const edited = kb.editBlock(state(), {
    light: 4, brightness: 40, speed: 4, colorful: false, color: [1, 2, 3], polling: 8000,
    nkro: false, mac: true, winLock: true, snapTap: true, sleep: 600, deepSleep: 3600,
  });
  const changed = [...edited.keys()].filter((i) => edited[i] !== BLOCK[i]);
  assert.deepEqual(changed, [2, 3, 4, 5, 7, 8, 9, 38, 39, 40, 42, 46, 47, 49, 50, 58]);
  const r = state(edited);
  assert.deepEqual([r.lightMode, r.brightness, r.speed, r.colorful, r.color], [4, 40, 4, false, [1, 2, 3]]);
  assert.equal(edited[4], 0); // The block stores max speed minus speed.
  assert.deepEqual([r.polling, r.seconds(kb.SLEEP), r.seconds(kb.DEEP_SLEEP)], [8000, 600, 3600]);
  assert.deepEqual(kb.editBlock(state()), BLOCK);
});

test('turning the light off and custom layouts', () => {
  const off = kb.editBlock(state(), { light: 0 });
  assert.deepEqual([off[1], off[2]], [1, 0]);
  assert.equal(state(off).lightMode, 0);
  const custom = new Uint8Array(BLOCK);
  custom[2] = 253;
  custom[10] = 2;
  assert.equal(state(custom).lightMode, 255);
  const kept = kb.editBlock(state(custom), { light: 255, brightness: 10 });
  assert.deepEqual([kept[2], kept[3], kept[10]], [253, 10, 2]);
  for (const changes of [{ light: 21 }, { light: 254 }, { brightness: 81 }, { speed: 5 }, { color: [256, 0, 0] },
    { polling: 500 }, { sleep: 61 }]) {
    assert.throws(() => kb.editBlock(state(), changes), RangeError);
  }
});

test('matrix settings change only their bytes', () => {
  const edited = kb.editBlock(state(), {
    matrix: 5, matrixBrightness: 80, matrixSpeed: 4, matrixColorful: false, matrixColor: [0, 128, 255],
  });
  assert.deepEqual([...edited.keys()].filter((i) => edited[i] !== BLOCK[i]), [30, 31, 32, 33, 35, 36, 37]);
  const off = kb.editBlock(state(), { matrix: 0 });
  assert.deepEqual([off[29], off[30], state(off).matrixMode], [1, 1, 0]);
  assert.equal(state(kb.editBlock(state(off), { matrix: 3 })).matrixMode, 3);
  for (const changes of [{ matrix: 6 }, { matrixBrightness: 81 }, { matrixSpeed: 5 }]) {
    assert.throws(() => kb.editBlock(state(), changes), RangeError);
  }
  assert.throws(() => kb.editBlock(state(BLOCK, { matrixSize: [0, 0] }), { matrix: 1 }), RangeError);
});

test('frames are RGB565 row by row', () => {
  const v = state();
  const heart = kb.decodeFrames(v, HEART_FRAME);
  assert.equal(heart.length, 1);
  assert.deepEqual([heart[0][18], heart[0][0]], [[248, 0, 0], [0, 0, 0]]);
  assert.deepEqual(kb.encodeFrames(v, heart), HEART_FRAME);
  const dots = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], ...Array(188).fill([0, 0, 0])];
  const data = kb.encodeFrames(v, [dots, dots]);
  assert.equal(data.length, 768);
  assert.deepEqual(data.subarray(0, 8), unhex('00f8 e007 1f00 ffff'));
  assert.deepEqual(data.subarray(384, 392), data.subarray(0, 8));
  assert.deepEqual(kb.decodeFrames(v, data)[1].slice(0, 4), [[248, 0, 0], [0, 252, 0], [0, 0, 248], [248, 252, 248]]);
  for (const frames of [[dots.slice(0, -1)], [[...dots.slice(0, -1), [256, 0, 0]]]]) {
    assert.throws(() => kb.encodeFrames(v, frames), RangeError);
  }
});

test('read runs inside a start/stop session', async () => {
  const k = fakeKeyboard();
  const d = driver(k);
  await d.open();
  const v = await d.read();
  assert.deepEqual([v.state, v.firmware, [...v.block]], ['ok', '1.13', [...BLOCK]]);
  assert.deepEqual(k.device.sent.slice(0, 5).map((f) => [f[1], f[2], f[4]]),
    [[0x10, 0, 0], [0x12, 0, 56], [0x12, 56, 15], [0x14, 0, 56], [0x14, 56, 8]]);
  assert.deepEqual(cmds(k).slice(5), [0x30, ...Array(7).fill(0x3e), 0x11]);
  assert.deepEqual([v.animation, v.battery, v.chargeFlag], [HEART_FRAME, 100, 2]);
});

test('apply writes the whole block and verifies it', async () => {
  const k = fakeKeyboard();
  const d = driver(k);
  await d.open();
  const v = await d.apply({ polling: 8000, brightness: 20 });
  const writes = k.device.sent.filter((f) => f[1] === kb.CMD_SET);
  assert.deepEqual(writes.map((f) => [f[2], f[4]]), [[0, 56], [56, 8]]);
  assert.deepEqual([v.polling, v.brightness], [8000, 20]);
  assert.equal(cmds(k).at(-1), kb.CMD_STOP);
});

test('a written block is confirmed once the keyboard reports it', async () => {
  const k = fakeKeyboard({ lag: 2 });
  const d = driver(k);
  await d.open();
  const v = await d.apply({ light: 4 });
  assert.equal(v.lightMode, 4);
  assert.equal(cmds(k).filter((c) => c === kb.CMD_GET).length, 2 + 3 * 2);
});

test('unchanged settings are not written; ignored writes are reported', async () => {
  let k = fakeKeyboard();
  let d = driver(k);
  await d.open();
  await d.apply({ polling: 4000 });
  assert.ok(!cmds(k).includes(kb.CMD_SET));
  k = fakeKeyboard({ acceptWrites: false });
  d = driver(k, { settleMs: 20 });
  await d.open();
  await assert.rejects(d.apply({ polling: 8000 }), { code: 'verify' });
  assert.equal(cmds(k).at(-1), kb.CMD_STOP);
});

test('battery is optional', async () => {
  const k = fakeKeyboard();
  const respond = k.device.respond;
  k.device.respond = (data) => {
    const replies = respond(data);
    if (data[1] === kb.CMD_BATTERY) replies[1][7] = 0; // refused
    return replies;
  };
  const d = driver(k);
  await d.open();
  const v = await d.read();
  assert.deepEqual([v.state, v.battery], ['ok', null]);
});

test('an animation is stored frame by frame, then played', async () => {
  const k = fakeKeyboard();
  const d = driver(k);
  await d.open();
  const dots = Array.from({ length: 192 }, (_, i) => [i % 2 ? 255 : 0, 0, 0]);
  const v = await d.writeAnimation([dots, dots, dots]);
  const sets = k.device.sent.filter((f) => f[1] === kb.CMD_SET);
  assert.equal(sets[0][8 + kb.MATRIX_MODE], 255); // parked while storing
  assert.equal(sets.at(-2)[8 + kb.MATRIX_MODE], kb.ANIMATION);
  const gif = k.device.sent.filter((f) => f[1] === kb.CMD_SET_GIF);
  // 384-byte frames in 56-byte chunks that never cross a frame: 6 x 56 + 48, three times.
  assert.equal(gif.length, 21);
  assert.deepEqual(gif.slice(0, 7).map((f) => f[4]), [56, 56, 56, 56, 56, 56, 48]);
  assert.equal(v.frameCount, 3);
  assert.equal(v.matrixMode, kb.ANIMATION);
  assert.deepEqual(k.gif.subarray(0, 1152), kb.encodeFrames(v, [dots, dots, dots]));
  await assert.rejects(d.writeAnimation(Array(33).fill(dots)), RangeError);
});
