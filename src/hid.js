// WebHID plumbing shared by the drivers: one open HIDDevice, its input reports in
// a queue, and a lock so only one request/reply exchange runs at a time.
//
// hidapi's blocking read() becomes "wait for the next queued report, up to a
// deadline"; the leading report-id byte hidapi wants on every write becomes the
// reportId argument of sendReport (0 for collections without report ids).

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const now = () => globalThis.performance?.now() ?? Date.now();

export class DeviceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DeviceError';
    this.code = code;
  }
}

export class Channel {
  /** @param {HIDDevice} device */
  constructor(device) {
    this.device = device;
    this.queue = [];
    this.waiter = null;
    this.chain = Promise.resolve();
    this.onReport = (event) => {
      const view = event.data;
      this.queue.push(new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)));
      if (this.queue.length > 256) this.queue.shift();
      this.waiter?.();
    };
  }

  async open() {
    if (!this.device.opened) {
      try {
        await this.device.open();
      } catch (error) {
        throw new DeviceError('io', `無法開啟裝置的設定介面（${error.message}）；確認沒有其他網頁正在使用它`);
      }
    }
    this.device.removeEventListener('inputreport', this.onReport);
    this.device.addEventListener('inputreport', this.onReport);
  }

  async close() {
    this.device.removeEventListener('inputreport', this.onReport);
    if (this.device.opened) await this.device.close();
  }

  /** Runs fn with exclusive use of the device; calls queue up in order. */
  lock(fn) {
    const run = this.chain.then(() => fn());
    this.chain = run.catch(() => {});
    return run;
  }

  /** Drops reports that arrived before a request: they answer someone else. */
  flush() {
    this.queue.length = 0;
  }

  /** Sends one output report padded or cut to exactly size bytes. */
  async send(bytes, size, reportId = 0) {
    const data = new Uint8Array(size);
    data.set(bytes.subarray(0, size));
    try {
      await this.device.sendReport(reportId, data);
    } catch (error) {
      throw new DeviceError('io', `無法寫入裝置（${error.message}）`);
    }
  }

  /** The next input report, or null once ms have passed. */
  next(ms) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        resolve(null);
      }, Math.max(0, ms));
      this.waiter = () => {
        clearTimeout(timer);
        this.waiter = null;
        resolve(this.queue.shift());
      };
    });
  }

  /** Reports until one passes accept() or the deadline passes (then null). */
  async waitFor(accept, ms) {
    const deadline = now() + ms;
    for (;;) {
      const left = deadline - now();
      if (left <= 0) return null;
      const report = await this.next(left);
      if (!report) return null;
      const value = accept(report);
      if (value) return value;
    }
  }
}

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
