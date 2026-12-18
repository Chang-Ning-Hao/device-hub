// HID interfaces Chrome can't use, reached through the local helper
// (helper/device_hub_helper.py) over a WebSocket on 127.0.0.1.
//
// Each interface the helper offers becomes a RemoteHIDDevice: the same shape the
// drivers use from WebHID (vendorId, productId, productName, collections, opened,
// open, close, sendReport and 'inputreport' events), so no driver needs to know.

export const HELPER_PORT = 47380;
export const HELPER_URL = `ws://127.0.0.1:${HELPER_PORT}`;

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (text) => new Uint8Array(text.match(/../g)?.map((h) => parseInt(h, 16)) ?? []);

export class RemoteHIDDevice extends EventTarget {
  constructor(bridge, info) {
    super();
    this.bridge = bridge;
    this.id = info.id;
    this.vendorId = info.vendorId;
    this.productId = info.productId;
    this.productName = info.productName;
    this.collections = info.collections;
    this.opened = false;
    this.oninputreport = null;
  }

  async open() {
    await this.bridge.request({ op: 'open', id: this.id });
    this.opened = true;
  }

  async close() {
    if (!this.opened) return;
    this.opened = false;
    await this.bridge.request({ op: 'close', id: this.id }).catch(() => {});
  }

  async sendReport(reportId, data) {
    if (!this.opened) throw new DOMException('裝置沒有開啟', 'InvalidStateError');
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
    await this.bridge.request({ op: 'send', id: this.id, reportId, data: toHex(bytes) });
  }

  /** Called by the bridge with one input report from the helper. */
  receive(reportId, bytes) {
    const event = new Event('inputreport');
    event.device = this;
    event.reportId = reportId;
    event.data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.oninputreport?.(event);
    this.dispatchEvent(event);
  }
}

/**
 * The connection to the helper. Fires 'connect'/'disconnect' (event.device) as its
 * devices come and go, and 'state' when the helper itself appears or goes away.
 */
export class Bridge extends EventTarget {
  constructor({ url = HELPER_URL, WebSocket: Socket = globalThis.WebSocket, retryMs = 5000 } = {}) {
    super();
    this.url = url;
    this.Socket = Socket;
    this.retryMs = retryMs;
    this.socket = null;
    this.connected = false;
    this.version = null;
    this.devices = new Map();
    this.pending = new Map();
    this.seq = 0;
    this.stopped = false;
    this.timer = null;
  }

  /** Starts connecting, and keeps retrying while the helper isn't running. */
  start() {
    this.stopped = false;
    if (!this.socket) this.dial();
    return this;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.socket?.close();
  }

  getDevices() {
    return [...this.devices.values()];
  }

  dial() {
    let socket;
    try {
      socket = new this.Socket(this.url);
    } catch {
      this.retry();
      return;
    }
    this.socket = socket;
    socket.onmessage = (event) => this.onMessage(JSON.parse(event.data));
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.drop();
      this.retry();
    };
    socket.onerror = () => {};
  }

  retry() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.dial(), this.retryMs);
  }

  /** The helper went away: fail what's waiting and disconnect every device. */
  drop() {
    for (const { reject } of this.pending.values()) reject(new Error('本機小程式已中斷'));
    this.pending.clear();
    this.sync([]);
    if (this.connected) {
      this.connected = false;
      this.dispatchEvent(new Event('state'));
    }
  }

  onMessage(msg) {
    if (msg.op === 'hello') {
      this.connected = true;
      this.version = msg.version;
      this.dispatchEvent(new Event('state'));
      this.sync(msg.devices);
    } else if (msg.op === 'devices') {
      this.sync(msg.devices);
    } else if (msg.op === 'input') {
      this.devices.get(msg.id)?.receive(msg.reportId, fromHex(msg.data));
    } else if (msg.op === 'ok' || msg.op === 'error') {
      const waiter = this.pending.get(msg.seq);
      if (!waiter) return;
      this.pending.delete(msg.seq);
      if (msg.op === 'ok') waiter.resolve();
      else waiter.reject(new Error(msg.message));
    }
  }

  /** Makes this.devices match the helper's list, firing connect/disconnect. */
  sync(list) {
    const ids = new Set(list.map((info) => info.id));
    for (const [id, device] of this.devices) {
      if (ids.has(id)) continue;
      this.devices.delete(id);
      device.opened = false;
      const event = new Event('disconnect');
      event.device = device;
      this.dispatchEvent(event);
    }
    for (const info of list) {
      if (this.devices.has(info.id)) continue;
      const device = new RemoteHIDDevice(this, info);
      this.devices.set(info.id, device);
      const event = new Event('connect');
      event.device = device;
      this.dispatchEvent(event);
    }
  }

  request(msg) {
    if (!this.connected || !this.socket) return Promise.reject(new Error('本機小程式沒有在執行'));
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(seq, { resolve, reject });
      this.socket.send(JSON.stringify({ ...msg, seq }));
    });
  }
}
