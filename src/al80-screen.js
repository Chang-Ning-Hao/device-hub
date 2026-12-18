// AL80 keyboard screen (Rongyuan "AL80 Screen Custom", wired 28E9:30AF).
//
// Taken from the maker's app (MK856.exe, RgDeviceManage.dll / RgModuleUI.dll).
// Every write is a 64-byte output report on interface 1 (usage page 0xFF60,
// usage 0x61, no report ids); the app never reads a reply. The app's hidapi
// buffer starts with 06 where the report id goes, which Windows drops, so
// byte 0 of the report is the app's byte 1, the packet kind:
//
//     40 head / 41 data / 42 end
//     <offset lo> <offset hi> <length> <sum lo> <sum hi> 00 <up to 56 bytes>
//
// where sum is the 16-bit sum of the 63 bytes after the report id, taken with
// the sum field still zero. Longer payloads go in 56-byte pieces, each with its
// offset. The payloads are screen commands:
//
//     A5 5A <cmd> <size hi> <size lo> <crc hi> <crc lo> [args]
//
// with CRC-16/MODBUS over cmd and size. The screen is 96 x 160 dots, RGB565
// big-endian, row by row; the boot animation is 96 x 64.

import { Channel, DeviceError, sleep } from './hid.js';

export const VID = 0x28e9;
export const PID = 0x30af;
export const USAGE_PAGE = 0xff60;
export const USAGE = 0x61;
// Only vendor and product: Chrome did not list the keyboard with a usage filter.
export const FILTERS = [{ vendorId: VID, productId: PID }];
export const REPORT_ID = 0;
export const REPORT_SIZE = 64;
export const CHUNK = 56;
export const WIDTH = 96;
export const HEIGHT = 160;
export const BOOT_HEIGHT = 64;
export const PICTURE_BYTES = WIDTH * HEIGHT * 2; // 0x7800
export const BOOT_BYTES = WIDTH * BOOT_HEIGHT * 2; // 0x3000
export const MAX_FRAMES = 64;
export const BOOT_FRAMES = 42;

export const HEAD = 0x40, DATA = 0x41, END = 0x42;
export const CMD_TIME = 0x09, CMD_DATE = 0x0a, CMD_PICTURE_DATA = 0x0c, CMD_DELETE = 0x0d, CMD_DELETE_DATA = 0x0e;
export const CMD_UPLOAD = 0x10, CMD_GIF_DATA = 0x11, CMD_FRAME_COUNT = 0x12, CMD_FPS = 0x13;
export const PAGES = { home: 0x0b, picture: 0x0d, gif: 0x0f };
/** GIF slots: [name, height]. Slot 2 is the boot animation. */
export const SLOTS = { 0: ['GIF 1', HEIGHT], 1: ['GIF 2', HEIGHT], 2: ['開機動畫', BOOT_HEIGHT] };

/** CRC-16/MODBUS. */
export function crc16(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
  }
  return crc;
}

/** A screen command: A5 5A cmd size(BE) crc(BE) args. size is the declared length. */
export function command(cmd, size, args = []) {
  const out = [0xa5, 0x5a, cmd & 0xff, (size >> 8) & 0xff, size & 0xff];
  const crc = crc16(out.slice(2));
  return Uint8Array.from([...out, crc >> 8, crc & 0xff, ...args]);
}

/** The 64-byte report data (without the report id) for one packet. */
export function packet(kind, offset = 0, data = [], length = data.length) {
  const out = new Uint8Array(REPORT_SIZE);
  out[0] = kind;
  out[1] = offset & 0xff;
  out[2] = (offset >> 8) & 0xff;
  out[3] = length;
  out.set(data.subarray ? data.subarray(0, CHUNK) : data.slice(0, CHUNK), 7);
  // The app sums its buffer bytes 1..63, i.e. these bytes 0..62; byte 63 is
  // past the end of its 64-byte buffer and never counted.
  let sum = 0;
  for (let i = 0; i < REPORT_SIZE - 1; i++) sum += out[i];
  out[4] = sum & 0xff;
  out[5] = (sum >> 8) & 0xff;
  return out;
}

/** The packets carrying payload as kind (HEAD or DATA), 56 bytes at a time. */
export function packets(kind, payload) {
  const out = [];
  for (let offset = 0; offset < payload.length; offset += CHUNK) {
    const piece = payload.subarray(offset, offset + CHUNK);
    out.push(packet(kind, offset, piece));
  }
  return out;
}

export const endPacket = () => packet(END, 0, [], CHUNK);

/** One dot as the screen stores it: RGB565, high byte first. */
export function rgb565(r, g, b) {
  return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
}

/** RGBA dots (an ImageData's data, width x height) to the screen's bytes. */
export function encodePixels(rgba, width = WIDTH, height = HEIGHT) {
  const out = new Uint8Array(width * height * 2);
  for (let i = 0; i < width * height; i++) {
    const value = rgb565(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    out[i * 2] = value >> 8;
    out[i * 2 + 1] = value & 0xff;
  }
  return out;
}

/** The screen's bytes back to RGBA (for previews and tests). */
export function decodePixels(bytes, width = WIDTH, height = HEIGHT) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const value = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
    const [r, g, b] = [value >> 11, (value >> 5) & 0x3f, value & 0x1f];
    out.set([(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2), 255], i * 4);
  }
  return out;
}

/** The time and date commands' data: [hour, minute, second], [century, year, month, day]. */
export function clockData(date) {
  const year = date.getFullYear();
  return {
    time: Uint8Array.of(date.getHours(), date.getMinutes(), date.getSeconds()),
    date: Uint8Array.of(Math.floor(year / 100), year % 100, date.getMonth() + 1, date.getDate()),
  };
}

export class AL80Screen {
  static id = 'al80-screen';
  static label = 'AL80 鍵盤螢幕';
  static summary = 'USB 線。同步時間日期、上傳圖片與 GIF 動畫、播放速度、切換畫面。';
  static filters = FILTERS;

  static matches(device) {
    return device.vendorId === VID && device.productId === PID
      && device.collections.some((c) => c.usagePage === USAGE_PAGE && c.usage === USAGE && c.outputReports?.length);
  }

  /**
   * @param {HIDDevice} device
   * @param {{pause?: (ms: number) => Promise<void>}} [options] pause replaces the waits the app makes
   */
  constructor(device, options = {}) {
    this.device = device;
    this.channel = new Channel(device);
    this.pause = options.pause ?? sleep;
  }

  open() {
    return this.channel.open();
  }

  close() {
    return this.channel.close();
  }

  async send(reports) {
    for (const report of reports) await this.channel.send(report, REPORT_SIZE, REPORT_ID);
  }

  head(payload) {
    return this.send(packets(HEAD, payload));
  }

  data(payload) {
    return this.send(packets(DATA, payload));
  }

  end() {
    return this.send([endPacket()]);
  }

  // The single steps, as the app's RgHidDevice::WriteDevice* methods.

  async _time(time) {
    await this.head(command(CMD_TIME, 3));
    await this.pause(10);
    await this.data(time);
    await this.end();
  }

  async _date(date) {
    await this.head(command(CMD_DATE, 4));
    await this.pause(10);
    await this.data(date);
    await this.end();
  }

  async _frameRate(cmd, value, slot) {
    await this.head(command(cmd, 2, [slot, value]));
    await this.pause(1);
    await this.end();
  }

  /** Sets the screen's clock (default: now). */
  syncClock(when = new Date()) {
    const { time, date } = clockData(when);
    return this.channel.lock(async () => {
      await this._time(time);
      await this._date(date);
    });
  }

  /** Shows a page: 'home' (clock), 'picture' or 'gif'. */
  showPage(page) {
    const cmd = PAGES[page];
    if (cmd === undefined) throw new DeviceError('value', `沒有這個畫面：${page}`);
    return this.channel.lock(async () => {
      await this.head(command(cmd, 1));
      await this.pause(10);
      await this.end();
    });
  }

  /** Writes the picture page: 96 x 160 dots as encodePixels() gives them. */
  writePicture(pixels) {
    if (pixels.length !== PICTURE_BYTES) throw new DeviceError('value', `圖片要 ${WIDTH}×${HEIGHT}`);
    return this.channel.lock(async () => {
      await this.head(command(CMD_UPLOAD, 1, [1]));
      await this.pause(300);
      await this.data(command(CMD_PICTURE_DATA, PICTURE_BYTES));
      await this.pause(10);
      await this.data(pixels);
      await this.end();
    });
  }

  /** Deletes the stored pictures (the app sends the delete 16 times). */
  deletePictures(times = 16) {
    return this.channel.lock(async () => {
      for (let i = 0; i < times; i++) {
        await this.head(command(CMD_DELETE, 0));
        await this.data(command(CMD_DELETE_DATA, 0));
        await this.pause(10);
        await this.end();
      }
    });
  }

  /** GIF playback speed for a slot, in frames per second. */
  setFps(fps, slot = 0) {
    if (!(fps >= 1 && fps <= 60)) throw new DeviceError('value', '播放速度要在 1–60 FPS');
    return this.channel.lock(() => this._frameRate(CMD_FPS, Math.round(fps), slot));
  }

  /** Clears a GIF slot. */
  deleteGif(slot = 0) {
    return this.channel.lock(async () => {
      await this._frameRate(CMD_FRAME_COUNT, 0, slot);
      await this._frameRate(CMD_FPS, 0, slot);
    });
  }

  /**
   * Writes a GIF slot. frames: encodePixels() output, 96 x 160 (slot 2: 96 x 64).
   * Slot 0 and 1 hold up to 64 frames; the boot animation (slot 2) takes 42.
   * Every 16th frame waits 3 s while the keyboard erases flash.
   */
  writeGif(frames, { slot = 0, fps = 24, onProgress } = {}) {
    if (!(slot in SLOTS)) throw new DeviceError('value', `沒有 GIF 欄位 ${slot}`);
    const size = slot === 2 ? BOOT_BYTES : PICTURE_BYTES;
    const limit = slot === 2 ? BOOT_FRAMES : MAX_FRAMES;
    if (!frames.length) throw new DeviceError('value', '沒有影格');
    if (frames.length > limit) throw new DeviceError('value', `${SLOTS[slot][0]} 最多 ${limit} 格`);
    if (frames.some((f) => f.length !== size)) throw new DeviceError('value', `每格要 ${WIDTH}×${size / WIDTH / 2}`);
    return this.channel.lock(async () => {
      await this._frameRate(CMD_FRAME_COUNT, 0, slot);
      await this._frameRate(CMD_FPS, 0, slot);
      await this.head(new Uint8Array(7));
      for (const [index, frame] of frames.entries()) {
        await this.data(command(CMD_UPLOAD, 3, [2, slot, index]));
        await this.pause(index % 16 === 0 ? 3000 : 30);
        await this.data(command(CMD_GIF_DATA, size));
        await this.data(frame);
        await this.pause(10);
        onProgress?.(index + 1, frames.length);
      }
      await this.end();
      await this._frameRate(CMD_FRAME_COUNT, frames.length, slot);
      await this._frameRate(CMD_FPS, Math.round(fps), slot);
    });
  }
}
