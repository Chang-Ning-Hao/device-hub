// Dot-matrix art for the Ctrl 87: preset animations, frame edits and the
// FOCUS LAB matrix JSON files.
//
// A frame is an array of [r, g, b], one per dot row by row, as encodeFrames in
// ctrl87.js takes it. The JSON files use the configurator's format,
// {"name", "speed", "data": ["#RRGGBB", ...]} with the frames one after another,
// so files move between this library and FOCUS LAB.

export const BLACK = [0, 0, 0];
// The configurator's pen colors.
export const PALETTE = ['#FF1C1C', '#FF4D4D', '#FF8A00', '#FFD700', '#63F200', '#00B7FF', '#0047FF', '#C084FC',
  '#FF00FF', '#FFFFFF', '#CCCCCC', '#888888', '#444444', '#222222', '#000000', '#8B4513'];
export const PRESET_FRAMES = 48; // The configurator's cap; the keyboard's own limit (32) applies first.

const { sin, cos, abs, atan2, hypot, floor, max, min, PI } = Math;
const clamp = (value, low, high) => max(low, min(high, value));
const rgb = (r, g, b) => [r, g, b].map((c) => clamp(floor(c + 0.5), 0, 255));

function hsv(hue, saturation, value) {
  const chroma = value * saturation;
  const x = chroma * (1 - abs(((hue / 60) % 2) - 1));
  const m = value - chroma;
  const [r, g, b] = hue < 60 ? [chroma, x, 0] : hue < 120 ? [x, chroma, 0] : hue < 180 ? [0, chroma, x]
    : hue < 240 ? [0, x, chroma] : hue < 300 ? [x, 0, chroma] : [chroma, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

const dim = (color, amount) => rgb(...color.map((c) => c * amount));

/** Calls dot(f, y, x) for every dot of every frame, frames one after another. */
function each(rows, columns, count, dot) {
  const dots = [];
  for (let f = 0; f < count; f++) {
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) dots.push(dot(f, y, x));
  }
  return dots;
}

function rainbow(rows, columns, count) {
  return each(rows, columns, count, (f, y, x) => rgb(...hsv((x / max(columns, 1) * 300 + f * 8) % 360, 1, 0.95)));
}

function aurora(rows, columns, count) {
  return each(rows, columns, count, (f, y, x) => {
    const wave = sin(x * 0.2 + f * 0.25) * cos(y * 0.3 + f * 0.15);
    return rgb(...hsv(140 + wave * 40, 0.8, 0.35 + wave * 0.25));
  });
}

function fire(rows, columns, count, random = Math.random) {
  return each(rows, columns, count, (f, y, x) => {
    const heat = (1 - y / max(rows, 1)) * 0.85 + sin(x * 0.35 + f * 0.55) * 0.08 + random() * 0.12;
    return heat < 0.25 ? BLACK : rgb(255 * heat, 80 * heat * heat, 10);
  });
}

function wave(rows, columns, count) {
  const top = max(rows - 1, 1);
  const width = max(1.2, rows * 0.42);
  const waves = max(1, min(3, floor(columns / 8 + 0.5)));
  return each(rows, columns, count, (f, y, x) => {
    const phase = (f / max(count, 1)) * PI * 2;
    const angle = (x / max(columns, 1)) * PI * 2 * waves + phase;
    const strength = max(0, 1 - abs(y - ((sin(angle) + 1) / 2) * top) / width);
    if (strength <= 0.08) return BLACK;
    const shade = (sin(angle * 1.6 + y * 0.55) + 1) / 2;
    const level = strength * (0.5 + shade * 0.5);
    return rgb(10 + shade * 35 * level, (90 + shade * 110) * level, (180 + shade * 75) * level);
  });
}

function expand(rows, columns, count) {
  const cy = (rows - 1) / 2;
  const cx = (columns - 1) / 2;
  let reach = -Infinity;
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) reach = max(reach, hypot(y - cy, x - cx));
  const width = max(0.85, min(rows, columns) * 0.28);
  const total = reach + width * 1.2;
  return each(rows, columns, count, (f, y, x) => {
    const radius = ((f + 0.5) / max(count, 1)) * total;
    const distance = hypot(y - cy, x - cx);
    const ring = max(0, 1 - abs(distance - radius) / width);
    const trail = distance < radius ? max(0, 1 - (radius - distance) / (width * 2.2)) * 0.22 : 0;
    const level = max(ring, trail);
    if (level <= 0.06) return BLACK;
    const hue = 18 + ((atan2(y - cy, x - cx) + PI) / (PI * 2)) * 42;
    return dim(hsv(hue, 0.9, 0.35 + level * 0.6), level);
  });
}

function breathe(rows, columns, count) {
  return each(rows, columns, count, (f) => {
    const level = (sin((f / count) * PI * 2) + 1) / 2;
    return rgb(255 * level, 90 * level, 20 * level);
  });
}

function spiral(rows, columns, count) {
  const cy = (rows - 1) / 2;
  const cx = (columns - 1) / 2;
  return each(rows, columns, count, (f, y, x) => {
    const turn = (f / max(count, 1)) * PI * 2;
    const angle = atan2(y - cy, x - cx) + turn;
    const distance = hypot(y - cy, x - cx);
    const arm = abs(sin(((angle + distance * 0.9) % (PI * 2)) * 2.4));
    if (arm < 0.32) return BLACK;
    const level = (arm - 0.32) / 0.68;
    const hue = (distance * 16 + f * 7 + (angle * 180) / PI) % 360;
    return dim(hsv(hue, 0.82, 0.28 + level * 0.68), level);
  });
}

function heart(rows, columns, count) {
  const cy = (rows - 1) / 2;
  const cx = (columns - 1) / 2;
  const halfWidth = max(columns / 2.55, 1);
  const halfHeight = max(rows / 2.45, 1);
  return each(rows, columns, count, (f, y, x) => {
    const time = f / max(count, 1);
    const beat = (time * 2) % 1;
    const size = clamp(beat < 0.18 ? 0.78 + beat * 1.4 : beat < 0.36 ? 1.08 - (beat - 0.18) * 1.1
      : beat < 0.52 ? 0.82 + (beat - 0.36) * 1.2 : 0.78 + sin(((beat - 0.52) / 0.48) * PI) * 0.08, 0.72, 1.12);
    const u = (x - cx) / (halfWidth * size);
    const v = -((y - cy) / (halfHeight * size));
    const shape = (u * u + v * v - 1) ** 3 - u * u * v ** 3;
    if (!(shape <= 0.02)) return BLACK;
    const light = 0.45 + max(0, 1 - abs(shape) * 8) * 0.35 + (size - 0.78) * 0.55;
    const hue = 348 + sin(time * PI * 2 + x * 0.2) * 8;
    return rgb(...hsv(hue, 0.92, clamp(light, 0.35, 1)));
  });
}

function dazzle(rows, columns, count) {
  const cy = (rows - 1) / 2;
  const cx = (columns - 1) / 2;
  return each(rows, columns, count, (f, y, x) => {
    const turn = (f / max(count, 1)) * PI * 2;
    const distance = hypot(y - cy, x - cx);
    const angle = atan2(y - cy, x - cx);
    const ripple = (sin(distance * 0.72 - turn * 2.1) + 1) / 2;
    const pulse = (sin(turn * 1.35 + distance * 0.38) + 1) / 2;
    const level = ripple * (0.42 + pulse * 0.5);
    if (level <= 0.1) return BLACK;
    const hue = ((angle * 180) / PI + distance * 24 + f * 11 + turn * 55) % 360;
    return dim(hsv(hue, 0.96, 0.42 + level * 0.56), level);
  });
}

function shimmer(rows, columns, count) {
  const width = max(1.4, hypot(rows, columns) * 0.22);
  return each(rows, columns, count, (f, y, x) => {
    const front = (f / max(count, 1)) * (rows + columns + 4) - 2;
    const level = max(0, 1 - abs(y + x * (rows / max(columns, 1)) - front) / width);
    if (level <= 0.06) return BLACK;
    const hue = (x / max(columns, 1)) * 55 + 12 + sin(y * 0.6 + f * 0.35) * 8;
    return dim(hsv(hue, 0.88, 0.35 + level * 0.62), level);
  });
}

export const PRESETS = {
  彩虹: rainbow, 極光: aurora, 火焰: fire, 波浪: wave, 擴散: expand,
  呼吸: breathe, 漩渦: spiral, 愛心: heart, 炫彩: dazzle, 流光: shimmer,
};

/** The named preset as frames for a columns x rows screen. */
export function preset(name, columns, rows, maxFrames) {
  const count = min(maxFrames, PRESET_FRAMES);
  const dots = PRESETS[name](rows, columns, count);
  const cells = columns * rows;
  const frames = [];
  for (let i = 0; i < dots.length; i += cells) frames.push(dots.slice(i, i + cells).map((dot) => [...dot]));
  return frames;
}

/** Moves a frame one dot; what leaves the screen is dropped. */
export function shift(frame, columns, direction) {
  const rows = [];
  for (let i = 0; i < frame.length; i += columns) rows.push(frame.slice(i, i + columns));
  const blank = () => Array.from({ length: columns }, () => [...BLACK]);
  let moved = rows;
  if (direction === 'up') moved = [...rows.slice(1), blank()];
  else if (direction === 'down') moved = [blank(), ...rows.slice(0, -1)];
  else if (direction === 'left') moved = rows.map((row) => [...row.slice(1), [...BLACK]]);
  else if (direction === 'right') moved = rows.map((row) => [[...BLACK], ...row.slice(0, -1)]);
  return moved.flat();
}

/** "#RGB" or "#RRGGBB" as [r, g, b]; anything else is off. */
export function parseColor(text) {
  let value = typeof text === 'string' ? text.trim().replace(/^#+/, '') : '';
  if (value.length === 3) value = [...value].map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(value)) return [...BLACK];
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
}

export const toHex = ([r, g, b]) => `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0').toUpperCase()).join('')}`;

/** Frames from a FOCUS LAB matrix JSON file; empty or unknown dots are off. */
export function loadJson(text, columns, rows, maxFrames) {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.data)) {
    throw new TypeError('不是 FOCUS LAB 的點陣 JSON 檔');
  }
  const cells = columns * rows;
  const data = value.data.slice(0, cells * maxFrames);
  const count = max(1, floor(data.length / cells));
  while (data.length < count * cells) data.push('');
  const frames = [];
  for (let i = 0; i < count; i++) frames.push(data.slice(i * cells, (i + 1) * cells).map(parseColor));
  return frames;
}

export function dumpJson(name, frames, speed) {
  return JSON.stringify({ name, speed, data: frames.flat().map(toHex) }, null, 2);
}

export const _fire = fire; // For tests: fire with a seeded random.
