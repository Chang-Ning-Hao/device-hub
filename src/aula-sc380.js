// AULA SC380 mouse settings through the vendor HID collection of its receiver.
//
// The frames are the ones the maker's driver (CBMouse.exe, class CDevDM) sends:
// 32-byte reports without a report id on interface 2, usage page 0xFF02,
//
//     request  <cmd> 00 <packets> <length> <27 data bytes> <checksum>
//     reply    <cmd> <status> ...
//
// where the checksum is the low byte of the sum of bytes 4..30 and the status is
// 0 ok, 1 busy, 2 mouse offline, 3 data error. Only commands that driver sends
// for this model are used. The mouse reports its DPI table (0x13) but not its
// report rate, sleep time or debounce: the caller has to remember those.

import { Channel, DeviceError, sleep } from './hid.js';

export const USAGE_PAGE = 0xff02;
export const LINKS = { '089d:062f': '2.4G 接收器', '088d:062e': 'USB 線' };
// Vendor and product only: with a usagePage filter Chrome on Windows did not
// list the cable's settings interface. matches() picks the 0xFF02 collection.
export const FILTERS = [
  { vendorId: 0x089d, productId: 0x062f },
  { vendorId: 0x088d, productId: 0x062e },
];
const MODEL_TAG = [0x4d, 0x31, 0x35, 0x32]; // "M152"

export const CMD_RATE = 0x02;
export const CMD_DPI = 0x03;
export const CMD_POWER = 0x07;
export const CMD_GET_DPI = 0x13;
export const CMD_STATUS = 0x30;

export const REPORT_SIZE = 32;
export const RATES = { 125: 8, 250: 4, 500: 2, 1000: 1 }; // Hz -> the driver's report-rate code
export const SLEEP_MINUTES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
export const DEBOUNCE_MS = [4, 6, 8, 10, 12, 14, 16, 18, 20];
// Preselected until the user applies their own values: the AULA driver's profile.
export const DEFAULTS = { rate: 1000, sleep: 6, debounce: 8 };
export const MAX_STAGES = 5;
// Sensor table from the driver's MS.ini: DPIRANGE=50,10000,50,1,1,10100,12000,100,201,1
export const DPI_VALUES = [];
for (let dpi = 50; dpi <= 10000; dpi += 50) DPI_VALUES.push(dpi);
for (let dpi = 10100; dpi <= 12000; dpi += 100) DPI_VALUES.push(dpi);
const DPI_SET = new Set(DPI_VALUES);

export function dpiCode(dpi) {
  if (!Number.isInteger(dpi) || !DPI_SET.has(dpi)) throw new RangeError(`SC380 不支援 ${dpi} DPI`);
  return dpi <= 10000 ? dpi / 50 : 201 + (dpi - 10100) / 100;
}

export function codeDpi(code) {
  if (code >= 1 && code <= 200) return code * 50;
  if (code >= 201 && code <= 220) return 10100 + (code - 201) * 100;
  return null;
}

const sum = (bytes, from, to) => {
  let total = 0;
  for (let i = from; i < to; i++) total += bytes[i];
  return total & 0xff;
};

/** The 32-byte request for cmd (no report id). */
export function frame(cmd, data = []) {
  if (data.length > 27) throw new RangeError('資料超過單一封包長度');
  const out = new Uint8Array(REPORT_SIZE);
  out.set([cmd, 0, 1, data.length]);
  out.set(data, 4);
  out[31] = sum(out, 4, 31);
  return out;
}

export function dpiData(stages, current) {
  if (!(stages.length >= 1 && stages.length <= MAX_STAGES) || !(current >= 0 && current < stages.length)) {
    throw new RangeError('DPI 檔位數或使用中檔位無效');
  }
  const data = new Uint8Array(27);
  data[1] = (current << 4) | stages.length;
  stages.forEach((dpi, i) => {
    // The driver leaves the Y bytes at zero: this model has no separate X/Y DPI.
    const code = dpiCode(dpi);
    data[2 + 4 * i] = code & 0xff;
    data[3 + 4 * i] = code >> 8;
  });
  return data;
}

export function rateData(hz) {
  if (!(hz in RATES)) throw new RangeError('回報率只能是 125、250、500 或 1000 Hz');
  return Uint8Array.of(RATES[hz]);
}

export function powerData(sleepMinutes, debounceMs) {
  if (!SLEEP_MINUTES.includes(sleepMinutes) || !DEBOUNCE_MS.includes(debounceMs)) {
    throw new RangeError('休眠時間或防抖時間超出範圍');
  }
  // Bytes 1 and 2 are two driver switches (one only for models with lighting);
  // the driver sends both as 0 for the SC380.
  return Uint8Array.of(sleepMinutes, 0, 0, debounceMs);
}

/** [battery level or null, charging, online] from a 0x30 reply. */
export function parseStatus(reply) {
  const data = reply.subarray(4, 31);
  if (MODEL_TAG.some((b, i) => data[i] !== b)) throw new DeviceError('model', '接收器回報的型號不是 SC380');
  return [data[9] <= 100 ? data[9] : null, data[8] !== 0, data[10] !== 0];
}

/** [stages, current stage] from a 0x13 reply. */
export function parseDpi(reply) {
  const length = Math.min(reply[3], 27);
  const data = reply.subarray(4, 4 + length);
  const count = data[0] & 0x0f;
  const current = data[0] >> 4;
  if (!(count >= 1 && count <= MAX_STAGES) || current >= count || length < 1 + 4 * count) {
    throw new DeviceError('data', '滑鼠回報的 DPI 資料無效');
  }
  const stages = [];
  for (let i = 0; i < count; i++) stages.push(codeDpi(data[1 + 4 * i] | (data[2 + 4 * i] << 8)));
  if (stages.includes(null)) throw new DeviceError('data', '滑鼠回報的 DPI 數值無效');
  return [stages, current];
}

export const checksumOk = (reply) => reply[31] === sum(reply, 4, 31);

export class AulaSC380 {
  static id = 'aula-sc380';
  static label = 'AULA SC380 滑鼠';
  static summary = '2.4G 接收器或 USB 線。電量、DPI 檔位、回報率、休眠、按鍵防抖。';
  static filters = FILTERS;

  /** True for the settings collection (not the receiver's mouse/keyboard ones). */
  static matches(device) {
    const key = `${device.vendorId.toString(16).padStart(4, '0')}:${device.productId.toString(16).padStart(4, '0')}`;
    return key in LINKS && device.collections.some((c) => c.usagePage === USAGE_PAGE && c.outputReports?.length);
  }

  /**
   * @param {HIDDevice} device
   * @param {{replyMs?: number, retries?: number, retryDelayMs?: number}} [options]
   */
  constructor(device, options = {}) {
    this.device = device;
    this.channel = new Channel(device);
    this.replyMs = options.replyMs ?? 1500;
    this.retries = options.retries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 300;
    const key = `${device.vendorId.toString(16).padStart(4, '0')}:${device.productId.toString(16).padStart(4, '0')}`;
    this.link = LINKS[key] ?? '';
  }

  open() {
    return this.channel.open();
  }

  close() {
    return this.channel.close();
  }

  /** One request and its reply; busy/error replies are retried. */
  async exchange(cmd, data = []) {
    const request = frame(cmd, data);
    for (let attempt = 0; attempt < this.retries; attempt++) {
      this.channel.flush();
      await this.channel.send(request, REPORT_SIZE);
      // Other programs (HaloBattery, the AULA driver) share this collection;
      // their replies and the receiver's 0xff notices are skipped.
      const reply = await this.channel.waitFor((r) => r.length >= REPORT_SIZE && r[0] === cmd && r, this.replyMs);
      if (!reply) throw new DeviceError('timeout', '滑鼠沒有回應');
      if (reply[1] === 0) return reply;
      if (reply[1] === 2) throw new DeviceError('offline', '滑鼠休眠或未開啟；移動滑鼠後再試一次');
      await sleep(this.retryDelayMs);
    }
    throw new DeviceError('busy', '滑鼠忙碌或回報資料錯誤，請稍後再試');
  }

  async _read() {
    let reply = await this.exchange(CMD_STATUS);
    if (!checksumOk(reply)) throw new DeviceError('data', '滑鼠狀態封包檢查碼錯誤');
    const [level, charging, online] = parseStatus(reply);
    const base = { link: this.link, level, charging, updatedAt: Date.now() };
    if (!online) return { ...base, state: 'offline', message: '滑鼠休眠或未開啟；移動滑鼠後重新讀取', stages: [], current: null };
    reply = await this.exchange(CMD_GET_DPI);
    if (!checksumOk(reply)) throw new DeviceError('data', 'DPI 封包檢查碼錯誤');
    const [stages, current] = parseDpi(reply);
    return { ...base, state: 'ok', message: '已連線', stages, current };
  }

  /** Battery, link and the DPI table. */
  read() {
    return this.channel.lock(() => this._read());
  }

  applyDpi(stages, current) {
    const data = dpiData(stages, current);
    return this.channel.lock(async () => {
      await this.exchange(CMD_DPI, data);
      const result = await this._read();
      if (result.state === 'ok' && (result.current !== current || result.stages.join() !== stages.join())) {
        throw new DeviceError('verify', '滑鼠回報的 DPI 與送出的設定不同');
      }
      return result;
    });
  }

  applyRate(hz) {
    const data = rateData(hz);
    return this.channel.lock(() => this.exchange(CMD_RATE, data)).then(() => undefined);
  }

  applyPower(sleepMinutes, debounceMs) {
    const data = powerData(sleepMinutes, debounceMs);
    return this.channel.lock(() => this.exchange(CMD_POWER, data)).then(() => undefined);
  }
}
