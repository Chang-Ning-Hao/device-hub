import test from 'node:test';
import assert from 'node:assert/strict';
import * as al80 from '../src/al80-screen.js';
import { AL80Screen } from '../src/al80-screen.js';
import { FakeHID, unhex } from './fake-hid.js';

// Interface 1 of the real AL80 (28E9:30AF): one vendor collection, no report ids.
const COLLECTIONS = [{ usagePage: 0xff60, usage: 0x61, inputReports: [{ reportId: 0 }], outputReports: [{ reportId: 0 }] }];

function fakeScreen() {
  const device = new FakeHID({ vendorId: al80.VID, productId: al80.PID, collections: COLLECTIONS });
  const pauses = [];
  const screen = new AL80Screen(device, { pause: async (ms) => pauses.push(ms) });
  return { device, screen, pauses };
}

/** Checks every report's framing and groups them as the keyboard would read them. */
function transactions(sent) {
  const out = [];
  let current = null;
  for (const report of sent) {
    assert.equal(report.length, 64);
    let sum = 0;
    for (let i = 0; i < 63; i++) sum += i === 4 || i === 5 ? 0 : report[i];
    assert.equal(report[4] | (report[5] << 8), sum & 0xffff, 'packet sum');
    const [kind, offset, length] = [report[0], report[1] | (report[2] << 8), report[3]];
    if (kind === al80.END) {
      assert.equal(length, 56);
      out.push({ kind: 'end' });
      current = null;
      continue;
    }
    if (offset === 0) {
      current = { kind: kind === al80.HEAD ? 'head' : 'data', bytes: [] };
      out.push(current);
    }
    assert.equal(offset, current.bytes.length, 'pieces in order');
    current.bytes.push(...report.subarray(7, 7 + length));
  }
  return out.map((t) => (t.bytes ? { kind: t.kind, bytes: Uint8Array.from(t.bytes) } : t));
}

test('CRC-16/MODBUS', () => {
  assert.equal(al80.crc16(new TextEncoder().encode('123456789')), 0x4b37);
});

test('screen commands carry a CRC over cmd and size', () => {
  const time = al80.command(al80.CMD_TIME, 3);
  assert.deepEqual([...time.subarray(0, 5)], [0xa5, 0x5a, 0x09, 0x00, 0x03]);
  const crc = al80.crc16([0x09, 0x00, 0x03]);
  assert.deepEqual([...time.subarray(5)], [crc >> 8, crc & 0xff]);
  assert.deepEqual([...al80.command(al80.CMD_PICTURE_DATA, 0x7800).subarray(2, 5)], [0x0c, 0x78, 0x00]);
});

test('payloads go in 56-byte pieces with offsets', () => {
  const reports = al80.packets(al80.DATA, new Uint8Array(al80.PICTURE_BYTES));
  assert.equal(reports.length, 549);
  const last = reports.at(-1);
  assert.equal(last[1] | (last[2] << 8), 548 * 56);
  assert.equal(last[3], 0x7800 - 548 * 56);
});

test('dots are RGB565, high byte first, row by row', () => {
  const rgba = new Uint8ClampedArray(al80.WIDTH * al80.HEIGHT * 4);
  rgba.set([255, 0, 0, 255], 0); // top left red
  rgba.set([0, 0, 255, 255], (al80.WIDTH - 1) * 4); // top right blue
  rgba.set([255, 255, 255, 255], al80.WIDTH * 4); // second row white
  const bytes = al80.encodePixels(rgba);
  assert.equal(bytes.length, 0x7800);
  assert.deepEqual([...bytes.subarray(0, 2)], [0xf8, 0x00]);
  assert.deepEqual([...bytes.subarray((al80.WIDTH - 1) * 2, al80.WIDTH * 2)], [0x00, 0x1f]);
  assert.deepEqual([...bytes.subarray(al80.WIDTH * 2, al80.WIDTH * 2 + 2)], [0xff, 0xff]);
  assert.deepEqual([...al80.decodePixels(bytes).subarray(0, 4)], [255, 0, 0, 255]);
});

test('matches the wired keyboard only by its 0xFF60 collection', () => {
  assert.ok(AL80Screen.matches({ vendorId: 0x28e9, productId: 0x30af, collections: COLLECTIONS }));
  assert.ok(!AL80Screen.matches({ vendorId: 0x28e9, productId: 0x30af, collections: [{ usagePage: 0xff31, usage: 0x74, outputReports: [] }] }));
  assert.ok(!AL80Screen.matches({ vendorId: 0x36b0, productId: 0x2009, collections: COLLECTIONS }));
});

test('syncClock sends time then date', async () => {
  const { device, screen, pauses } = fakeScreen();
  await screen.open();
  await screen.syncClock(new Date(2026, 11, 18, 9, 5, 7));
  const t = transactions(device.sent);
  assert.deepEqual(t.map((x) => x.kind), ['head', 'data', 'end', 'head', 'data', 'end']);
  assert.deepEqual(t[0].bytes, al80.command(al80.CMD_TIME, 3));
  assert.deepEqual([...t[1].bytes], [9, 5, 7]);
  assert.deepEqual(t[3].bytes, al80.command(al80.CMD_DATE, 4));
  assert.deepEqual([...t[4].bytes], [20, 26, 12, 18]);
  assert.deepEqual(pauses, [10, 10]);
});

test('writePicture: announce, size, dots, end', async () => {
  const { device, screen, pauses } = fakeScreen();
  const dots = Uint8Array.from({ length: al80.PICTURE_BYTES }, (_, i) => i & 0xff);
  await screen.writePicture(dots);
  const t = transactions(device.sent);
  assert.deepEqual(t.map((x) => x.kind), ['head', 'data', 'data', 'end']);
  assert.deepEqual(t[0].bytes, al80.command(0x10, 1, [1]));
  assert.deepEqual(t[1].bytes, al80.command(0x0c, 0x7800));
  assert.deepEqual(t[2].bytes, dots);
  assert.deepEqual(pauses, [300, 10]);
  assert.throws(() => screen.writePicture(new Uint8Array(10)), /96×160/);
});

test('writeGif: clears the slot, sends each frame, then count and speed', async () => {
  const { device, screen, pauses } = fakeScreen();
  const frames = [1, 2].map((v) => new Uint8Array(al80.PICTURE_BYTES).fill(v));
  const progress = [];
  await screen.writeGif(frames, { slot: 1, fps: 12, onProgress: (n, total) => progress.push(`${n}/${total}`) });
  const t = transactions(device.sent);
  const rate = (cmd, value) => al80.command(cmd, 2, [1, value]);
  assert.deepEqual(t.map((x) => x.kind), [
    'head', 'end', 'head', 'end', 'head',
    'data', 'data', 'data', 'data', 'data', 'data',
    'end', 'head', 'end', 'head', 'end']);
  assert.deepEqual(t[0].bytes, rate(0x12, 0));
  assert.deepEqual(t[2].bytes, rate(0x13, 0));
  assert.deepEqual(t[4].bytes, new Uint8Array(7));
  assert.deepEqual(t[5].bytes, al80.command(0x10, 3, [2, 1, 0]));
  assert.deepEqual(t[6].bytes, al80.command(0x11, 0x7800));
  assert.deepEqual(t[7].bytes, frames[0]);
  assert.deepEqual(t[8].bytes, al80.command(0x10, 3, [2, 1, 1]));
  assert.deepEqual(t[10].bytes, frames[1]);
  assert.deepEqual(t[12].bytes, rate(0x12, 2));
  assert.deepEqual(t[14].bytes, rate(0x13, 12));
  assert.deepEqual(pauses, [1, 1, 3000, 10, 30, 10, 1, 1]);
  assert.deepEqual(progress, ['1/2', '2/2']);
});

test('writeGif checks frame size and count', () => {
  const { screen } = fakeScreen();
  assert.throws(() => screen.writeGif([]), /沒有影格/);
  assert.throws(() => screen.writeGif([new Uint8Array(al80.PICTURE_BYTES)], { slot: 2 }), /96×64/);
  assert.throws(() => screen.writeGif(Array(65).fill(new Uint8Array(al80.PICTURE_BYTES))), /最多 64/);
});

test('showPage, setFps, deleteGif and deletePictures', async () => {
  const { device, screen } = fakeScreen();
  await screen.showPage('gif');
  await screen.setFps(30, 0);
  await screen.deleteGif(0);
  await screen.deletePictures(2);
  const t = transactions(device.sent);
  assert.deepEqual(t[0].bytes, al80.command(0x0f, 1));
  assert.deepEqual(t[2].bytes, al80.command(0x13, 2, [0, 30]));
  assert.deepEqual(t[4].bytes, al80.command(0x12, 2, [0, 0]));
  assert.deepEqual(t[6].bytes, al80.command(0x13, 2, [0, 0]));
  assert.deepEqual(t.slice(8).map((x) => x.kind), ['head', 'data', 'end', 'head', 'data', 'end']);
  assert.deepEqual(t[8].bytes, al80.command(0x0d, 0));
  assert.deepEqual(t[9].bytes, al80.command(0x0e, 0));
  assert.throws(() => screen.showPage('nope'), /沒有這個畫面/);
  assert.throws(() => screen.setFps(0), /1–60/);
  assert.equal(unhex('06').length, 1);
});
