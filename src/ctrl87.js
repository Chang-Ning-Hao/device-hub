// Ctrl 87 (C87) keyboard settings through its VIA raw-HID collection.
//
// The frames are the ones the maker's FOCUS LAB web configurator sends to this
// model (wired 36B0:2009, protocol 4, "C87" layout): 64-byte reports on usage
// page 0xFF60 / usage 0x61,
//
//     request  AA <cmd> <offset lo> <offset hi> <length> 00 00 00 <data>
//     reply    AA <cmd> ... byte 7 = 55 when accepted, data from byte 8
//
// inside a 0x10 (start) / 0x11 (stop) session. Every setting here lives in one
// 64-byte block (0x14 read, 0x15 write): the block is read, only the bytes being
// changed are edited and the whole block is written back, like the configurator.
//
// The dot-matrix screen plays up to 32 GIF frames (0x3E read, 0x3F write):
// RGB565 little-endian dots row by row, each frame padded to 128 bytes. Its
// effect, brightness, speed and frame count are in the same block. Pictures are
// written as GIF frames too: firmware 1.13 accepts the configurator's custom
// picture command (0x3B) but never stores it.

import { Channel, DeviceError, sleep } from './hid.js';

export const VID = 0x36b0;
export const PID = 0x2009;
export const USAGE_PAGE = 0xff60;
export const USAGE = 0x61;
// Vendor and product only (Chrome did not match usage filters on these keyboards); matches() picks the collection.
export const FILTERS = [{ vendorId: VID, productId: PID }];
export const WEB_URL = 'https://focuslab.rdmctmzt.com/';
const REPORT = 0xaa;
const ACCEPTED = 0x55;
export const CMD_START = 0x10;
export const CMD_STOP = 0x11;
export const CMD_DEVICE = 0x12;
export const CMD_GET = 0x14;
export const CMD_SET = 0x15;
export const CMD_GET_GIF = 0x3e;
export const CMD_SET_GIF = 0x3f;
export const CMD_BATTERY = 0x30; // Reply byte 8: percent, byte 9: charge flag.
export const REPORT_SIZE = 64;
export const CHUNK = 56;
export const DEVICE_SIZE = 71;
export const BLOCK_SIZE = 64;

export const LIGHT_MODES = [
  [1, '流光溢彩'], [2, '五彩繽紛'], [3, '呼吸'], [4, '常亮'], [5, '踏雪無痕'],
  [6, '泛起漣漪'], [7, '旋轉乾坤'], [8, '流星趕月'], [9, '龍騰虎躍'], [10, '泉湧奔流'],
  [11, '大鵬展翅'], [12, '百花齊放'], [13, '落雨紛紛'], [14, '一觸即發'], [15, '橫掃千軍'],
  [16, '收放自如'], [17, '雙龍出海'], [18, '合縱連橫'], [19, '兩泉其美'], [20, '蜻蜓點水'],
];
const LIGHT_IDS = new Set(LIGHT_MODES.map(([id]) => id));
export const STEADY = 4; // The only built-in effect without a speed.
export const POLLING = { 8000: 0, 4000: 1, 2000: 2, 1000: 3 };
export const SLEEP_SECONDS = [1, 3, 5, 10, 20, 30, 45, 60].map((minutes) => minutes * 60);
// Dot-matrix effects: [name, uses brightness, uses speed, uses color] (C87 layout).
export const MATRIX_MODES = {
  1: ['眨眼睛', true, true, true],
  2: ['恐龍噴火', true, true, false],
  3: ['駭客代碼雨', true, true, false],
  4: ['自訂圖案（鍵盤內建）', false, false, true],
  5: ['GIF 動畫', true, true, true],
};
export const ANIMATION = 5;
const DOWNLOADING = 255;

// Byte positions in the C87 protocol-4 block (FOCUS LAB parseFuncInfoV2).
export const LIGHT_OFF = 1, LIGHT_MODE = 2, BRIGHTNESS = 3, SPEED = 4, COLORFUL = 5, RED = 7, CUSTOM = 10;
export const MATRIX_OFF = 29, MATRIX_MODE = 30, MATRIX_BRIGHTNESS = 31, MATRIX_SPEED = 32, MATRIX_COLORFUL = 33, MATRIX_RED = 35;
export const NKRO = 38, MAC = 39, WIN_LOCK = 40, POLL = 42, SLEEP = 46, DEEP_SLEEP = 49, SNAP_TAP = 58, FRAMES = 59;

/** What the keyboard reported: device info, the settings block and the animation. */
export class KeyboardState {
  constructor(fields = {}) {
    Object.assign(this, {
      state: 'waiting', message: '尚未讀取鍵盤', firmware: '', maxBrightness: 0, maxSpeed: 0,
      block: new Uint8Array(BLOCK_SIZE), updatedAt: null, matrixSize: [0, 0], // columns, rows
      matrixMaxBrightness: 0, matrixMaxSpeed: 0, maxFrames: 0, animation: new Uint8Array(0),
      battery: null, chargeFlag: 0, // Non-zero on the cable; read as 2 at 100 %.
    }, fields);
  }

  with(fields) {
    return new KeyboardState({ ...this, ...fields });
  }

  get lightMode() {
    // 0 = off; 253+ are the configurator's custom layouts.
    const b = this.block;
    return b[LIGHT_OFF] === 1 ? 0 : b[LIGHT_MODE] + (b[LIGHT_MODE] >= 253 ? b[CUSTOM] : 0);
  }
  get brightness() { return this.block[BRIGHTNESS]; }
  get speed() { return Math.max(0, this.maxSpeed - this.block[SPEED]); }
  get colorful() { return this.block[COLORFUL] === 1; }
  get color() { return Array.from(this.block.subarray(RED, RED + 3)); }
  get polling() {
    const found = Object.entries(POLLING).find(([, code]) => code === this.block[POLL]);
    return found ? Number(found[0]) : null;
  }
  // 0 = off; the configurator's "all off" keeps the effect byte.
  get matrixMode() { return this.block[MATRIX_OFF] ? 0 : this.block[MATRIX_MODE]; }
  get matrixBrightness() { return this.block[MATRIX_BRIGHTNESS]; }
  get matrixSpeed() { return this.block[MATRIX_SPEED]; }
  get matrixColorful() { return this.block[MATRIX_COLORFUL] === 1; }
  get matrixColor() { return Array.from(this.block.subarray(MATRIX_RED, MATRIX_RED + 3)); }
  get hasMatrix() { return this.matrixSize[0] > 0 && this.matrixSize[1] > 0; }
  get frameCount() { return Math.min(Math.max(1, this.block[FRAMES]), this.maxFrames); }
  get frameSize() {
    const [columns, rows] = this.matrixSize;
    return Math.ceil((columns * rows * 2) / 128) * 128;
  }
  flag(position) { return this.block[position] === 1; }
  seconds(position) {
    const b = this.block;
    return b[position] | (b[position + 1] << 8) | (b[position + 2] << 16);
  }
}

function checkColor(color) {
  if (color?.length !== 3 || !Array.from(color).every((c) => Number.isInteger(c) && c >= 0 && c <= 255)) {
    throw new RangeError('顏色無效');
  }
  return color;
}

/** Frames (each one [r, g, b] per dot, row by row) as the keyboard stores them. */
export function encodeFrames(state, frames) {
  const [columns, rows] = state.matrixSize;
  const size = state.frameSize;
  const data = new Uint8Array(size * frames.length);
  frames.forEach((dots, f) => {
    if (dots.length !== columns * rows) throw new RangeError('圖案大小與點陣不符');
    dots.forEach((pixel, i) => {
      const [r, g, b] = checkColor(pixel);
      const value = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
      data[f * size + 2 * i] = value & 0xff;
      data[f * size + 2 * i + 1] = value >> 8;
    });
  });
  return data;
}

export function decodeFrames(state, data) {
  const [columns, rows] = state.matrixSize;
  const size = state.frameSize;
  const frames = [];
  if (!size) return frames;
  for (let start = 0; start + size <= data.length; start += size) {
    const dots = [];
    for (let i = start; i < start + columns * rows * 2; i += 2) {
      const v = data[i] | (data[i + 1] << 8);
      dots.push([(v >> 11) << 3, ((v >> 5) & 63) << 2, (v & 31) << 3]);
    }
    frames.push(dots);
  }
  return frames;
}

/** The 64-byte request (no report id). */
export function frame(cmd, offset = 0, data = [], length = null) {
  length ??= data.length;
  if (8 + data.length > REPORT_SIZE) throw new RangeError('資料超過單一封包長度');
  const out = new Uint8Array(REPORT_SIZE);
  out.set([REPORT, cmd, offset & 0xff, offset >> 8, length, 0, 0, 0]);
  out.set(data, 8);
  return out;
}

/** KeyboardState fields reported in the device info. */
export function parseDevice(info) {
  const tag = [0xaa, 0xbb, 0xb0, 0x36, 0x09, 0x20];
  if (info.length < DEVICE_SIZE || tag.some((b, i) => info[i] !== b)) {
    throw new DeviceError('model', '鍵盤回報的型號不是 Ctrl 87');
  }
  if (info[8] < 4) throw new DeviceError('protocol', '鍵盤韌體的設定格式較舊，請用 FOCUS LAB 更新後再試');
  const matrix = info[31] === 1;
  return {
    firmware: `${info[7]}.${info[6].toString(16).padStart(2, '0')}`,
    maxBrightness: info[16],
    maxSpeed: info[17],
    matrixSize: matrix ? [info[34], info[33]] : [0, 0],
    matrixMaxBrightness: info[35],
    matrixMaxSpeed: info[36],
    maxFrames: matrix && info[37] ? info[38] || 60 : 0,
  };
}

/**
 * The block with only the given settings changed. Keys: light, brightness, speed,
 * colorful, color, polling, nkro, mac, winLock, snapTap, sleep, deepSleep, matrix,
 * matrixBrightness, matrixSpeed, matrixColorful, matrixColor.
 */
export function editBlock(state, changes = {}) {
  const c = changes;
  const block = new Uint8Array(state.block);
  const range = (value, max, message) => {
    if (!Number.isInteger(value) || value < 0 || value > max) throw new RangeError(message);
    return value;
  };
  if (c.light != null) {
    // Same fields the configurator writes when an effect is picked; custom
    // layouts (253+) are left as they are.
    if (c.light === 0) [block[LIGHT_OFF], block[LIGHT_MODE], block[CUSTOM]] = [1, 0, 0];
    else if (LIGHT_IDS.has(c.light)) [block[LIGHT_OFF], block[LIGHT_MODE], block[CUSTOM]] = [0, c.light, 0];
    else if (c.light !== state.lightMode) throw new RangeError('不支援的燈效');
  }
  if (c.brightness != null) block[BRIGHTNESS] = range(c.brightness, state.maxBrightness, '亮度超出範圍');
  if (c.speed != null) block[SPEED] = state.maxSpeed - range(c.speed, state.maxSpeed, '速度超出範圍');
  if (c.colorful != null) block[COLORFUL] = c.colorful ? 1 : 0;
  if (c.color != null) block.set(checkColor(c.color), RED);
  if (c.matrix != null) {
    if (!state.hasMatrix) throw new RangeError('這把鍵盤沒有點陣螢幕');
    if (c.matrix === 0) block[MATRIX_OFF] = 1;
    else if (c.matrix in MATRIX_MODES) [block[MATRIX_OFF], block[MATRIX_MODE]] = [0, c.matrix];
    else if (c.matrix !== state.matrixMode) throw new RangeError('不支援的點陣效果');
  }
  if (c.matrixBrightness != null) {
    block[MATRIX_BRIGHTNESS] = range(c.matrixBrightness, state.matrixMaxBrightness, '點陣亮度超出範圍');
  }
  if (c.matrixSpeed != null) block[MATRIX_SPEED] = range(c.matrixSpeed, state.matrixMaxSpeed, '點陣速度超出範圍');
  if (c.matrixColorful != null) block[MATRIX_COLORFUL] = c.matrixColorful ? 1 : 0;
  if (c.matrixColor != null) block.set(checkColor(c.matrixColor), MATRIX_RED);
  if (c.polling != null) {
    if (!(c.polling in POLLING)) throw new RangeError('回報率只能是 8000、4000、2000 或 1000 Hz');
    block[POLL] = POLLING[c.polling];
  }
  for (const [position, value] of [[NKRO, c.nkro], [MAC, c.mac], [WIN_LOCK, c.winLock], [SNAP_TAP, c.snapTap]]) {
    if (value != null) block[position] = value ? 1 : 0;
  }
  for (const [position, value] of [[SLEEP, c.sleep], [DEEP_SLEEP, c.deepSleep]]) {
    if (value == null) continue;
    if (!Number.isInteger(value) || (!SLEEP_SECONDS.includes(value) && value !== state.seconds(position))) {
      throw new RangeError('休眠時間超出範圍');
    }
    block.set([value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff], position);
  }
  return block;
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export class Ctrl87 {
  static id = 'ctrl87';
  static label = 'Ctrl 87 鍵盤';
  static summary = 'USB 線。電量、背光、點陣螢幕與 GIF 動畫、回報率、全鍵無衝等。';
  static filters = FILTERS;

  static matches(device) {
    return device.vendorId === VID && device.productId === PID
      && device.collections.some((c) => c.usagePage === USAGE_PAGE && c.usage === USAGE);
  }

  /**
   * @param {HIDDevice} device
   * @param {{replyMs?: number, settleMs?: number, settleStepMs?: number}} [options]
   */
  constructor(device, options = {}) {
    this.device = device;
    this.channel = new Channel(device);
    this.replyMs = options.replyMs ?? 1000;
    // Measured on the real keyboard: a written block is reported ~0.3 s later.
    this.settleMs = options.settleMs ?? 2000;
    this.settleStepMs = options.settleStepMs ?? 150;
  }

  open() {
    return this.channel.open();
  }

  close() {
    return this.channel.close();
  }

  async exchange(cmd, offset = 0, data = [], length = null) {
    const request = frame(cmd, offset, data, length);
    // The configurator retries a refused command once after 100 ms.
    for (let attempt = 0; attempt < 2; attempt++) {
      this.channel.flush();
      await this.channel.send(request, REPORT_SIZE);
      // Lighting and sync notices share this collection and are skipped.
      const reply = await this.channel.waitFor((r) => {
        const start = r[0] === REPORT ? 0 : r[1] === REPORT ? 1 : -1;
        if (start < 0 || r.length < start + 8 || r[start + 1] !== cmd) return null;
        return r.subarray(start);
      }, this.replyMs);
      if (!reply) throw new DeviceError('timeout', '鍵盤沒有回應');
      if (reply[7] === ACCEPTED) return reply;
      await sleep(100);
    }
    throw new DeviceError('refused', '鍵盤拒絕了這個指令');
  }

  async readArea(cmd, size) {
    const data = new Uint8Array(size);
    for (let offset = 0; offset < size;) {
      const length = Math.min(CHUNK, size - offset);
      const reply = await this.exchange(cmd, offset, [], length);
      data.set(reply.subarray(8, 8 + length), offset);
      offset += length;
    }
    return data;
  }

  async writeArea(cmd, data) {
    for (let offset = 0; offset < data.length; offset += CHUNK) {
      await this.exchange(cmd, offset, data.subarray(offset, offset + CHUNK));
    }
  }

  async writeFrames(data, size) {
    // As the configurator sends them: no chunk crosses a frame, and the keyboard
    // gets time to erase its flash after the first one.
    let offset = 0;
    while (offset < data.length) {
      const length = Math.min(CHUNK, size - (offset % size));
      await this.exchange(CMD_SET_GIF, offset, data.subarray(offset, offset + length));
      const end = offset + length;
      if (offset === 0) await sleep(Math.max(120, Math.ceil(data.length / 4096) * 20 + 40));
      else if (end % 1024 === 0 || end % size === 0) await sleep(2);
      offset = end;
    }
  }

  async settle(cmd, expected, message) {
    const deadline = Date.now() + this.settleMs;
    while (!same(await this.readArea(cmd, expected.length), expected)) {
      if (Date.now() >= deadline) throw new DeviceError('verify', message);
      await sleep(this.settleStepMs);
    }
  }

  async _read() {
    const info = parseDevice(await this.readArea(CMD_DEVICE, DEVICE_SIZE));
    const block = await this.readArea(CMD_GET, BLOCK_SIZE);
    let value = new KeyboardState({ state: 'ok', message: '已連線', block, updatedAt: Date.now(), ...info });
    try {
      const reply = await this.exchange(CMD_BATTERY, 0, [], CHUNK);
      value = value.with({ battery: Math.min(100, reply[8]), chargeFlag: reply[9] });
    } catch (error) {
      if (error.code !== 'refused') throw error;
    }
    if (!value.hasMatrix || !value.maxFrames) return value;
    // Small: all 32 frames read in about 0.1 s.
    return value.with({ animation: await this.readArea(CMD_GET_GIF, value.frameSize * value.frameCount) });
  }

  session(action) {
    return this.channel.lock(async () => {
      await this.exchange(CMD_START);
      try {
        return await action();
      } finally {
        try {
          await this.exchange(CMD_STOP);
        } catch {
          // The result matters more than a lost stop.
        }
      }
    });
  }

  /** Device info, the settings block, battery and the stored animation. */
  read() {
    return this.session(() => this._read());
  }

  /** Writes only the given settings (see editBlock) and confirms them. */
  apply(changes) {
    return this.session(async () => {
      // Start from the keyboard's own block: its Fn shortcuts can change
      // settings since the page was read.
      const current = await this._read();
      const block = editBlock(current, changes);
      if (same(block, current.block)) return current;
      await this.writeArea(CMD_SET, block);
      await this.settle(CMD_GET, block, '鍵盤回報的設定與送出的不同');
      return current.with({ block, updatedAt: Date.now() });
    });
  }

  /** Stores the frames and plays them; one frame is a still picture, the speed sets the pace. */
  writeAnimation(frames) {
    return this.session(async () => {
      const current = await this._read();
      if (!(frames.length >= 1 && frames.length <= current.maxFrames)) {
        throw new RangeError(`GIF 最多 ${current.maxFrames} 格`);
      }
      const data = encodeFrames(current, frames);
      const block = editBlock(current, { matrix: ANIMATION });
      block[FRAMES] = frames.length;
      // Like the configurator: the screen is parked while the frames are stored.
      const loading = new Uint8Array(block);
      loading[MATRIX_MODE] = DOWNLOADING;
      await this.writeArea(CMD_SET, loading);
      await this.writeFrames(data, current.frameSize);
      await this.writeArea(CMD_SET, block);
      await this.settle(CMD_GET, block, '鍵盤回報的設定與送出的不同');
      await this.settle(CMD_GET_GIF, data, '鍵盤回報的動畫與送出的不同');
      return current.with({ block, animation: data, updatedAt: Date.now() });
    });
  }
}
