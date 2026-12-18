import test from 'node:test';
import assert from 'node:assert/strict';
import * as mouse from '../src/aula-sc380.js';
import { AulaSC380 } from '../src/aula-sc380.js';
import { FakeHID, unhex } from './fake-hid.js';

// Read from the real mouse through its 2.4G receiver.
const pad = (bytes, last) => {
  const out = new Uint8Array(32);
  out.set(bytes);
  out[31] = last;
  return out;
};
const STATUS_REPLY = pad(unhex('3000010b 4d313532 011611aa 00340100'), 0xec);
const DPI_REPLY = pad(unhex('13000119 25 10000000 20000000 30000000 80000000 dc000000'), 0xe1);
const status = (cmd, value) => {
  const out = new Uint8Array(32);
  out[0] = cmd;
  out[1] = value;
  return out;
};
const COLLECTIONS = [{ usagePage: 0xff02, usage: 1, outputReports: [{}] }];

function fake(replies) {
  return new FakeHID({
    vendorId: 0x089d, productId: 0x062f, collections: COLLECTIONS,
    respond: () => [replies.shift() ?? []].filter((r) => r.length),
  });
}
const driver = (device, options = {}) => new AulaSC380(device, { replyMs: 50, retryDelayMs: 1, ...options });

test('requests match the driver frame', () => {
  const request = mouse.frame(mouse.CMD_STATUS);
  assert.equal(request.length, 32);
  assert.deepEqual([...request.subarray(0, 4)], [0x30, 0, 1, 0]);
  assert.equal(request[31], 0);
  const rate = mouse.frame(mouse.CMD_RATE, mouse.rateData(500));
  assert.deepEqual([...rate.subarray(0, 5)], [0x02, 0, 1, 1, 2]);
  assert.equal(rate[31], 2);
  assert.throws(() => mouse.frame(mouse.CMD_DPI, new Uint8Array(28)), RangeError);
});

test('real replies parse and their checksums hold', () => {
  for (const reply of [STATUS_REPLY, DPI_REPLY]) assert.ok(mouse.checksumOk(reply));
  assert.deepEqual(mouse.parseStatus(STATUS_REPLY), [52, false, true]);
  assert.deepEqual(mouse.parseDpi(DPI_REPLY), [[800, 1600, 2400, 6400, 12000], 2]);
});

test('DPI data is the get reply layout behind a zero', () => {
  const data = mouse.dpiData([800, 1600, 2400, 6400, 12000], 2);
  assert.equal(data.length, 27);
  assert.equal(data[0], 0);
  assert.deepEqual([...data.subarray(1, 22)], [...DPI_REPLY.subarray(4, 25)]);
});

test('DPI codes follow the sensor table', () => {
  for (const [dpi, code] of [[50, 1], [800, 16], [10000, 200], [10100, 201], [12000, 220]]) {
    assert.equal(mouse.dpiCode(dpi), code);
    assert.equal(mouse.codeDpi(code), dpi);
  }
  for (const bad of [0, 25, 10050, 12100, 800.5, '800']) assert.throws(() => mouse.dpiCode(bad), RangeError);
  assert.equal(mouse.codeDpi(0), null);
  assert.equal(mouse.codeDpi(221), null);
  assert.equal(mouse.DPI_VALUES.length, 220);
});

test('stage count, current stage, rate and power are checked', () => {
  for (const [stages, current] of [[[], 0], [[800, 800, 800, 800, 800, 800], 0], [[800], 1], [[800], -1]]) {
    assert.throws(() => mouse.dpiData(stages, current), RangeError);
  }
  const broken = new Uint8Array(DPI_REPLY);
  broken[4] = 0x26; // current stage 2 of ... 6 stages
  assert.throws(() => mouse.parseDpi(broken), { code: 'data' });
  assert.deepEqual(Object.fromEntries(Object.keys(mouse.RATES).map((hz) => [hz, mouse.rateData(Number(hz))[0]])),
    { 125: 8, 250: 4, 500: 2, 1000: 1 });
  assert.deepEqual([...mouse.powerData(6, 8)], [6, 0, 0, 8]);
  for (const [s, d] of [[0, 8], [11, 8], [6, 5], [6, 22]]) assert.throws(() => mouse.powerData(s, d), RangeError);
  assert.throws(() => mouse.rateData(2000), RangeError);
});

test('another model is refused', () => {
  const other = new Uint8Array(STATUS_REPLY);
  other[7] = 0x33;
  assert.throws(() => mouse.parseStatus(other), { code: 'model' });
});

test('other programs\' replies and receiver notices are skipped', async () => {
  const device = new FakeHID({
    vendorId: 0x089d, productId: 0x062f, collections: COLLECTIONS,
    respond: () => [STATUS_REPLY, Uint8Array.of(0xff), DPI_REPLY],
  });
  const m = driver(device);
  await m.open();
  assert.deepEqual(await m.exchange(mouse.CMD_GET_DPI), DPI_REPLY);
  assert.equal(device.sent.length, 1);
  assert.deepEqual(device.sent[0], mouse.frame(mouse.CMD_GET_DPI));
});

test('busy is retried, offline is reported, silence times out', async () => {
  let m = driver(fake([status(0x13, 1), DPI_REPLY]));
  await m.open();
  assert.deepEqual(await m.exchange(0x13), DPI_REPLY);
  assert.equal(m.device.sent.length, 2);
  m = driver(fake([status(0x13, 2)]));
  await m.open();
  await assert.rejects(m.exchange(0x13), { code: 'offline' });
  m = driver(fake([status(0x13, 1), status(0x13, 3), status(0x13, 1)]));
  await m.open();
  await assert.rejects(m.exchange(0x13), { code: 'busy' });
  m = driver(fake([]));
  await m.open();
  await assert.rejects(m.exchange(0x13), { code: 'timeout' });
});

test('read reports battery and DPI', async () => {
  const m = driver(fake([STATUS_REPLY, DPI_REPLY]));
  await m.open();
  const state = await m.read();
  assert.deepEqual([state.state, state.level, state.stages, state.current, state.link],
    ['ok', 52, [800, 1600, 2400, 6400, 12000], 2, '2.4G 接收器']);
  assert.deepEqual(m.device.sent.map((f) => f[0]), [0x30, 0x13]);
});

test('a sleeping mouse skips the DPI read', async () => {
  const asleep = new Uint8Array(STATUS_REPLY);
  asleep[14] = 0;
  asleep[31] = (asleep[31] - 1) & 0xff;
  const m = driver(fake([asleep]));
  await m.open();
  const state = await m.read();
  assert.equal(state.state, 'offline');
  assert.equal(m.device.sent.length, 1);
});

test('applying DPI writes, then reads back and verifies', async () => {
  let m = driver(fake([status(0x03, 0), STATUS_REPLY, DPI_REPLY]));
  await m.open();
  const state = await m.applyDpi([800, 1600, 2400, 6400, 12000], 2);
  assert.equal(state.current, 2);
  assert.deepEqual(m.device.sent.map((f) => f[0]), [0x03, 0x30, 0x13]);
  m = driver(fake([status(0x03, 0), STATUS_REPLY, DPI_REPLY]));
  await m.open();
  await assert.rejects(m.applyDpi([800, 1600, 2400, 6400, 12000], 1), { code: 'verify' });
});

test('only the settings collection matches', () => {
  assert.ok(AulaSC380.matches({ vendorId: 0x089d, productId: 0x062f, collections: COLLECTIONS }));
  assert.ok(!AulaSC380.matches({ vendorId: 0x089d, productId: 0x062f, collections: [{ usagePage: 1, usage: 2 }] }));
  assert.ok(!AulaSC380.matches({ vendorId: 0x1234, productId: 0x062f, collections: COLLECTIONS }));
});
