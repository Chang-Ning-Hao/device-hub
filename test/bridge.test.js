import test from 'node:test';
import assert from 'node:assert/strict';
import { Bridge, RemoteHIDDevice } from '../src/bridge.js';
import { AulaSC380 } from '../src/aula-sc380.js';
import { driverFor } from '../src/index.js';

const INFO = {
  id: 'mi_02', vendorId: 0x089d, productId: 0x062f, productName: 'Wireless-Receiver',
  collections: [{ usagePage: 0xff02, usage: 0, inputReports: [{ reportId: 0 }], outputReports: [{ reportId: 0 }] }],
};

/** A WebSocket stand-in: records what the page sends, lets the test play the helper. */
class FakeSocket {
  static last;
  constructor(url) {
    this.url = url;
    this.sent = [];
    FakeSocket.last = this;
  }
  send(text) {
    this.sent.push(JSON.parse(text));
    this.onsend?.(JSON.parse(text));
  }
  close() {
    this.onclose?.();
  }
  helper(msg) {
    this.onmessage({ data: JSON.stringify(msg) });
  }
}

function start() {
  const bridge = new Bridge({ WebSocket: FakeSocket, retryMs: 10 });
  const events = [];
  for (const type of ['connect', 'disconnect', 'state']) {
    bridge.addEventListener(type, (event) => events.push([type, event.device?.id]));
  }
  bridge.start();
  return { bridge, events, socket: FakeSocket.last };
}

test('hello lists devices and fires connect', () => {
  const { bridge, events, socket } = start();
  assert.equal(socket.url, 'ws://127.0.0.1:47380');
  socket.helper({ op: 'hello', version: '0.1.0', devices: [INFO] });
  assert.equal(bridge.connected, true);
  assert.deepEqual(events, [['state', undefined], ['connect', 'mi_02']]);
  const [device] = bridge.getDevices();
  assert.ok(device instanceof RemoteHIDDevice);
  assert.equal(driverFor(device), AulaSC380);
  bridge.stop();
});

test('open, sendReport and input reports go through the helper', async () => {
  const { bridge, socket } = start();
  socket.helper({ op: 'hello', version: '0.1.0', devices: [INFO] });
  socket.onsend = (msg) => socket.helper({ op: 'ok', seq: msg.seq });
  const [device] = bridge.getDevices();
  await device.open();
  assert.equal(device.opened, true);
  await device.sendReport(0, new Uint8Array([0x30, 0, 1, 0xff]));
  assert.deepEqual(socket.sent.map(({ seq, ...m }) => m), [
    { op: 'open', id: 'mi_02' },
    { op: 'send', id: 'mi_02', reportId: 0, data: '300001ff' },
  ]);
  const got = [];
  device.addEventListener('inputreport', (event) => got.push([event.reportId, [...new Uint8Array(event.data.buffer)]]));
  socket.helper({ op: 'input', id: 'mi_02', reportId: 0, data: '3002' });
  assert.deepEqual(got, [[0, [0x30, 2]]]);
  bridge.stop();
});

test('helper errors reject the request', async () => {
  const { bridge, socket } = start();
  socket.helper({ op: 'hello', version: '0.1.0', devices: [INFO] });
  socket.onsend = (msg) => socket.helper({ op: 'error', seq: msg.seq, message: '寫入失敗' });
  await assert.rejects(bridge.getDevices()[0].open(), /寫入失敗/);
  bridge.stop();
});

test('a device leaving, and the helper closing, fire disconnect', async () => {
  const { bridge, events, socket } = start();
  socket.helper({ op: 'hello', version: '0.1.0', devices: [INFO] });
  socket.helper({ op: 'devices', devices: [] });
  assert.deepEqual(events.at(-1), ['disconnect', 'mi_02']);
  socket.helper({ op: 'devices', devices: [INFO] });
  const pending = bridge.request({ op: 'open', id: 'mi_02' });
  socket.close();
  await assert.rejects(pending, /中斷/);
  assert.equal(bridge.connected, false);
  assert.deepEqual(events.slice(-2), [['disconnect', 'mi_02'], ['state', undefined]]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.notEqual(FakeSocket.last, socket, 'retries after the helper goes away');
  bridge.stop();
});

test('the SC380 driver reads status and DPI through a remote device', async () => {
  // Replies captured from the real mouse on its USB cable through the helper.
  const replies = {
    30: '3000010b4d313532011611aa016401' + '00'.repeat(16) + '1d',
    13: '130001192510000000200000003000000080000000dc000000' + '00'.repeat(6) + 'e1',
  };
  const { bridge, socket } = start();
  socket.helper({ op: 'hello', version: '0.1.0', devices: [{ ...INFO, vendorId: 0x088d, productId: 0x062e }] });
  socket.onsend = (msg) => {
    socket.helper({ op: 'ok', seq: msg.seq });
    const reply = msg.op === 'send' && replies[msg.data.slice(0, 2)];
    if (reply) setTimeout(() => socket.helper({ op: 'input', id: 'mi_02', reportId: 0, data: reply }), 1);
  };
  const mouse = new AulaSC380(bridge.getDevices()[0], { replyMs: 200, retryDelayMs: 1 });
  await mouse.open();
  const result = await mouse.read();
  assert.equal(result.link, 'USB 線');
  assert.equal(result.state, 'ok');
  assert.equal(result.level, 100);
  assert.equal(result.stages.length, 5);
  await mouse.close();
  bridge.stop();
});
