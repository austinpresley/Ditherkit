import type { Algorithm, Family, Levels, Pixels, RenderOptions, RGB } from "./types.ts";
import { luminance } from "./palettes.ts";
import { pixelCount } from "./pixel-shape.ts";

// Pipeline:
//   downsample by pixelSize -> denoise -> blur -> sharpen -> levels -> (mosaic cell average)
//   -> dither -> upscale (crisp / soft / rounded) -> alpha

const FLOYD_STEINBERG: Algorithm = { id: "floyd-steinberg", name: "Floyd–Steinberg", family: "diffusion" };

export const ALGORITHMS: Algorithm[] = [
  FLOYD_STEINBERG,
  { id: "atkinson", name: "Atkinson", family: "diffusion" },
  { id: "jarvis", name: "Jarvis–Judice–Ninke", family: "diffusion" },
  { id: "stucki", name: "Stucki", family: "diffusion" },
  { id: "burkes", name: "Burkes", family: "diffusion" },
  { id: "sierra", name: "Sierra", family: "diffusion" },
  { id: "sierra-2", name: "Sierra two-row", family: "diffusion" },
  { id: "sierra-lite", name: "Sierra Lite", family: "diffusion" },
  { id: "shiau-fan", name: "Shiau–Fan", family: "diffusion" },
  { id: "shiau-fan-2", name: "Shiau–Fan 2", family: "diffusion" },
  { id: "fan", name: "Fan", family: "diffusion" },
  { id: "false-fs", name: "False Floyd–Steinberg", family: "diffusion" },

  { id: "bayer-2", name: "Bayer 2×2", family: "ordered" },
  { id: "bayer-4", name: "Bayer 4×4", family: "ordered" },
  { id: "bayer-8", name: "Bayer 8×8", family: "ordered" },
  { id: "bayer-16", name: "Bayer 16×16", family: "ordered" },
  { id: "cluster-4", name: "Clustered 4×4", family: "ordered" },
  { id: "cluster-8", name: "Clustered 8×8", family: "ordered" },
  { id: "threshold", name: "Threshold", family: "ordered" },

  { id: "halftone-dot", name: "Round dot", family: "halftone" },
  { id: "halftone-ellipse", name: "Ellipse", family: "halftone" },
  { id: "halftone-diamond", name: "Diamond", family: "halftone" },
  { id: "halftone-line", name: "Line", family: "halftone" },
  { id: "halftone-cross", name: "Crosshatch", family: "halftone" },

  { id: "mosaic-round", name: "Mosaic round", family: "mosaic" },
  { id: "mosaic-square", name: "Mosaic square", family: "mosaic" },

  { id: "blue-noise", name: "Blue noise", family: "noise" },
  { id: "ign", name: "Gradient noise", family: "noise" },
  { id: "white-noise", name: "White noise", family: "noise" },
  { id: "xerox", name: "Xerox grain", family: "noise" },

  { id: "beam-h", name: "H beam", family: "modulation" },
  { id: "beam-v", name: "V beam", family: "modulation" },
];

export const FAMILIES: { id: Family; name: string }[] = [
  { id: "diffusion", name: "Diffusion" },
  { id: "ordered", name: "Ordered" },
  { id: "halftone", name: "Halftone" },
  { id: "mosaic", name: "Mosaic" },
  { id: "noise", name: "Noise" },
  { id: "modulation", name: "Modulation" },
];

// [dx, dy, weight] taps, normalised by div.
export const KERNELS: Record<string, { div: number; taps: [number, number, number][] }> = {
  "floyd-steinberg": { div: 16, taps: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
  "false-fs": { div: 8, taps: [[1, 0, 3], [0, 1, 3], [1, 1, 2]] },
  atkinson: { div: 8, taps: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]] },
  jarvis: {
    div: 48,
    taps: [[1, 0, 7], [2, 0, 5], [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3],
      [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1]],
  },
  stucki: {
    div: 42,
    taps: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2],
      [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1]],
  },
  burkes: { div: 32, taps: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2]] },
  sierra: {
    div: 32,
    taps: [[1, 0, 5], [2, 0, 3], [-2, 1, 2], [-1, 1, 4], [0, 1, 5], [1, 1, 4], [2, 1, 2],
      [-1, 2, 2], [0, 2, 3], [1, 2, 2]],
  },
  "sierra-2": { div: 16, taps: [[1, 0, 4], [2, 0, 3], [-2, 1, 1], [-1, 1, 2], [0, 1, 3], [1, 1, 2], [2, 1, 1]] },
  "sierra-lite": { div: 4, taps: [[1, 0, 2], [-1, 1, 1], [0, 1, 1]] },
  "shiau-fan": { div: 8, taps: [[1, 0, 4], [-2, 1, 1], [-1, 1, 1], [0, 1, 2]] },
  "shiau-fan-2": { div: 16, taps: [[1, 0, 8], [-3, 1, 1], [-2, 1, 1], [-1, 1, 2], [0, 1, 4]] },
  fan: { div: 16, taps: [[1, 0, 7], [-2, 1, 1], [-1, 1, 3], [0, 1, 5]] },
};

export const DEFAULT_LEVELS: Levels = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };

export const DEFAULTS: RenderOptions = {
  algorithm: "floyd-steinberg",
  strength: 1,
  serpentine: true,
  cell: 8,
  angle: 45,
  mode: "mono",
  steps: 4,
  dark: [0, 0, 0],
  light: [255, 255, 255],
  palette: null,
  rgbLevels: 2,
  pixelSize: 1,
  blur: 0,
  sharpen: 0,
  denoise: 0,
  levels: DEFAULT_LEVELS,
  invert: false,
  edge: "crisp",
  bleed: 0,
  alphaThreshold: 0,
  originX: 0,
  originY: 0,
  seed: 1,
};

export const NO_COLOR = 65535;
const MAX_INDEXED_COLORS = 256;
const MAX_RGB_LEVELS = 40; // 40³ output colors still fit in the separation indices.
const MAX_BLUR_RADIUS = 20;

// Yield a checkpoint every few thousand operations, including within unusually long rows.
const CHECKPOINT = 4096;
const CHECKPOINT_MASK = CHECKPOINT - 1;
type Steps<T> = Generator<void, T>;

function finish<T>(steps: Steps<T>): T {
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

function range(name: string, value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be between ${min} and ${max}.`);
  }
}

function checkColor(color: RGB, name: string): void {
  if (!Array.isArray(color) || color.length !== 3) throw new TypeError(`${name} must be an RGB triple.`);
  range(name, color[0], 0, 255);
  range(name, color[1], 0, 255);
  range(name, color[2], 0, 255);
}

function checkPalette(colors: RGB[], max: number): void {
  if (!Array.isArray(colors) || colors.length > max) throw new RangeError(`Palette must contain at most ${max} colors.`);
  for (let i = 0; i < colors.length; i++) checkColor(colors[i]!, "Palette color");
}

function checkPaletteSize(n: number): void {
  range("Palette size", n, 1, MAX_INDEXED_COLORS);
  if (!Number.isInteger(n)) throw new RangeError("Palette size must be an integer.");
}

function checkOutputOptions(o: RenderOptions): void {
  range("rgbLevels", o.rgbLevels, 2, MAX_RGB_LEVELS);
  if (o.palette !== null) checkPalette(o.palette, MAX_INDEXED_COLORS);
  if (o.mode !== "rgb" && o.mode !== "indexed") {
    if (o.mode !== "mono" && o.mode !== "tone") throw new RangeError("Unknown color mode.");
    if (o.mode === "tone") range("steps", o.steps, 2, 256);
    checkColor(o.dark, "Dark color");
    checkColor(o.light, "Light color");
  }
}

function thresholdSize(id: string): number {
  const size = Number(id.slice(id.indexOf("-") + 1));
  if (!Number.isInteger(size) || size < 2 || size > 64) {
    throw new RangeError("Threshold matrix size must be an integer from 2 to 64.");
  }
  if (id.startsWith("bayer-") && (size & (size - 1)) !== 0) {
    throw new RangeError("Bayer matrix size must be a power of two.");
  }
  return size;
}

function checkRenderOptions(o: RenderOptions): void {
  checkOutputOptions(o);
  if (typeof o.algorithm !== "string") throw new TypeError("Algorithm must be a string.");
  if (o.algorithm.startsWith("bayer-") || o.algorithm.startsWith("cluster-")) thresholdSize(o.algorithm);
  range("blur", o.blur, 0, MAX_BLUR_RADIUS);
  range("pixelSize", o.pixelSize, 1, 0x7fffffff);
  range("cell", o.cell, 1, 0x7fffffff);
  range("originX", o.originX, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  range("originY", o.originY, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  range("angle", o.angle, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  range("seed", o.seed, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  range("strength", o.strength, 0, 1);
  range("denoise", o.denoise, 0, 1);
  range("sharpen", o.sharpen, 0, 2);
  range("bleed", o.bleed, -1, 1);
  range("alphaThreshold", o.alphaThreshold, 0, 255);

  const { inBlack, inWhite, gamma, outBlack, outWhite } = o.levels;
  range("Levels input black", inBlack, 0, 255);
  range("Levels input white", inWhite, 0, 255);
  range("Levels gamma", gamma, 0.1, 9.99);
  range("Levels output black", outBlack, 0, 255);
  range("Levels output white", outWhite, 0, 255);
  if (o.edge !== "crisp" && o.edge !== "soft" && o.edge !== "rounded") throw new RangeError("Unknown edge style.");
}

export function algorithmInfo(id: string): Algorithm {
  return ALGORITHMS.find((a) => a.id === id) ?? FLOYD_STEINBERG;
}

// ---------------------------------------------------------------- threshold maps

export function bayerMatrix(n: number): number[] {
  range("Bayer matrix size", n, 1, 64);
  let m = [0];
  let size = 1;
  while (size < n) {
    const s2 = size * 2;
    const next = new Array<number>(s2 * s2);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = (m[y * size + x] ?? 0) * 4;
        next[y * s2 + x] = v;
        next[y * s2 + x + size] = v + 2;
        next[(y + size) * s2 + x] = v + 3;
        next[(y + size) * s2 + x + size] = v + 1;
      }
    }
    m = next;
    size = s2;
  }
  return m;
}

/** Ranks a spot function over an n×n cell into a threshold matrix (0..n²-1), centre first. */
export function rankMatrix(n: number, spot: (u: number, v: number) => number): number[] {
  range("Rank matrix size", n, 1, 64);
  if (!Number.isInteger(n)) throw new RangeError("Rank matrix size must be an integer.");
  const cells: { i: number; s: number }[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) cells.push({ i: y * n + x, s: spot((x + 0.5) / n - 0.5, (y + 0.5) / n - 0.5) + (y * n + x) * 1e-9 });
  }
  cells.sort((a, b) => a.s - b.s);
  const out = new Array<number>(n * n);
  cells.forEach((c, r) => (out[c.i] = r));
  return out;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Void-and-cluster blue noise (Ulichney 1993) on a toroidal size×size grid. Thresholds in [0, 1). */
export function buildBlueNoise(size: number, sigma: number, seed: number): Float32Array {
  return finish(buildBlueNoiseSteps(size, sigma, seed));
}

function* buildBlueNoiseSteps(size: number, sigma: number, seed: number): Steps<Float32Array> {
  range("Blue noise size", size, 1, 64);
  range("Blue noise sigma", sigma, Number.EPSILON, 8);
  if (!Number.isInteger(size)) throw new RangeError("Blue noise size must be an integer.");
  const n = size * size;
  const radius = Math.ceil(sigma * 3.5);
  const wrap = Math.ceil(radius / size) * size;
  const kernel: [number, number, number][] = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) kernel.push([dx, dy, Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))]);
  }
  const energy = new Float64Array(n);
  const bits = new Uint8Array(n);
  const splat = (i: number, sign: number) => {
    const x = i % size;
    const y = (i / size) | 0;
    for (const [dx, dy, w] of kernel) {
      const k = ((y + dy + wrap) % size) * size + ((x + dx + wrap) % size);
      energy[k] = (energy[k] ?? 0) + sign * w;
    }
  };
  const tightestCluster = () => {
    let best = -1, bestE = -Infinity;
    for (let i = 0; i < n; i++) { const e = energy[i] ?? 0; if (bits[i] && e > bestE) { bestE = e; best = i; } }
    return best;
  };
  const largestVoid = () => {
    let best = -1, bestE = Infinity;
    for (let i = 0; i < n; i++) { const e = energy[i] ?? 0; if (!bits[i] && e < bestE) { bestE = e; best = i; } }
    return best;
  };

  const rand = mulberry32(seed);
  const initial = Math.max(1, Math.floor(n / 10));
  for (let placed = 0; placed < initial;) {
    const i = Math.floor(rand() * n);
    if (!bits[i]) { bits[i] = 1; splat(i, 1); placed++; }
    if ((placed & 7) === 0) yield;
  }
  for (let iter = 0; iter < n; iter++) {
    if ((iter & 7) === 0) yield;
    const c = tightestCluster();
    bits[c] = 0; splat(c, -1);
    const v = largestVoid();
    bits[v] = 1; splat(v, 1);
    if (v === c) break;
  }
  const rank = new Int32Array(n);
  const protoBits = bits.slice();
  const protoEnergy = energy.slice();
  for (let r = initial - 1; r >= 0; r--) {
    if ((r & 7) === 0) yield;
    const c = tightestCluster();
    bits[c] = 0; splat(c, -1);
    rank[c] = r;
  }
  bits.set(protoBits);
  energy.set(protoEnergy);
  for (let r = initial; r < n; r++) {
    if ((r & 7) === 0) yield;
    const v = largestVoid();
    bits[v] = 1; splat(v, 1);
    rank[v] = r;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = ((rank[i] ?? 0) + 0.5) / n;
  return out;
}

const cache: { bayer: Record<number, number[]>; cluster: Record<number, number[]>; blue: Float32Array | null } = {
  bayer: {},
  cluster: {},
  blue: null,
};
const BLUE_SIZE = 64;

const frac = (v: number) => v - Math.floor(v);
const mod = (a: number, n: number) => ((a % n) + n) % n;

/**
 * Threshold t(x, y, v) in [0, 1]: a value moves up one level when its fractional part exceeds t.
 * `v` is the pixel's own value (0–1), used by patterns that bend with brightness.
 */
export type Threshold = (x: number, y: number, v: number) => number;

export function makeThreshold(o: RenderOptions): Threshold {
  return finish(thresholdSteps(o));
}

function* thresholdSteps(o: RenderOptions): Steps<Threshold> {
  const ox = Math.round(o.originX);
  const oy = Math.round(o.originY);
  const id = o.algorithm;
  const cell = Math.max(2, o.cell);

  if (id.startsWith("bayer-") || id.startsWith("cluster-")) {
    const size = thresholdSize(id);
    const table = id.startsWith("bayer-") ? cache.bayer : cache.cluster;
    const m = table[size] ?? (table[size] = id.startsWith("bayer-") ? bayerMatrix(size) : rankMatrix(size, (u, v) => u * u + v * v));
    const area = size * size;
    // Clustered dots grow from the centre: invert the rank so the centre goes dark first.
    const flip = id.startsWith("cluster-");
    return (x, y) => {
      const r = ((m[mod(y + oy, size) * size + mod(x + ox, size)] ?? 0) + 0.5) / area;
      return flip ? 1 - r : r;
    };
  }
  if (id === "blue-noise") {
    const b = cache.blue ?? (cache.blue = yield* buildBlueNoiseSteps(BLUE_SIZE, 1.9, 7));
    return (x, y) => b[mod(y + oy, BLUE_SIZE) * BLUE_SIZE + mod(x + ox, BLUE_SIZE)] ?? 0.5;
  }
  if (id === "ign") return (x, y) => frac(52.9829189 * frac(0.06711056 * (x + ox) + 0.00583715 * (y + oy)));
  if (id === "white-noise") return (x, y) => hash2(x + ox, y + oy, o.seed);
  if (id === "xerox") {
    // Clumpy noise: value noise at 2px plus a little fine grain, like toner on a photocopy.
    const s = o.seed;
    const lattice = (x: number, y: number) => {
      const fx = (x + ox) / 2, fy = (y + oy) / 2;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
      const a = hash2(x0, y0, s), b = hash2(x0 + 1, y0, s), c = hash2(x0, y0 + 1, s), d = hash2(x0 + 1, y0 + 1, s);
      return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    };
    return (x, y) => Math.min(1, Math.max(0, 0.5 + (lattice(x, y) - 0.5) * 1.6 + (hash2(x + ox, y + oy, s + 7) - 0.5) * 0.25));
  }
  if (id.startsWith("halftone-")) {
    const a = (o.angle * Math.PI) / 180;
    const ca = Math.cos(a), sa = Math.sin(a);
    const k = (2 * Math.PI) / cell;
    const shape = id.slice(9);
    return (x, y) => {
      const px = x + ox + 0.5, py = y + oy + 0.5;
      const u = px * ca + py * sa;
      const v = -px * sa + py * ca;
      if (shape === "line") return 0.5 + 0.5 * Math.cos(k * v);
      if (shape === "cross") {
        // Two triangle-wave line screens. Their union covers 1-(1-f)² of the cell, so squaring the
        // threshold keeps total ink coverage equal to darkness.
        const tu = 1 - Math.abs(2 * frac(u / cell) - 1), tv = 1 - Math.abs(2 * frac(v / cell) - 1);
        return Math.max(tu, tv) ** 2;
      }
      if (shape === "diamond") return 1 - (Math.abs(frac(u / cell) - 0.5) + Math.abs(frac(v / cell) - 0.5));
      if (shape === "ellipse") return 0.5 + 0.3 * Math.cos(k * u) + 0.2 * Math.cos(k * v);
      return 0.5 + 0.25 * (Math.cos(k * u) + Math.cos(k * v));
    };
  }
  if (id.startsWith("mosaic-")) {
    // Area-linear dots on a square grid. Values are already averaged per cell (see render).
    const period = Math.round(cell);
    const square = id === "mosaic-square";
    return (x, y) => {
      const du = frac((x + ox + 0.5) / period) - 0.5;
      const dv = frac((y + oy + 0.5) / period) - 0.5;
      const area = square ? (2 * Math.max(Math.abs(du), Math.abs(dv))) ** 2 : Math.PI * (du * du + dv * dv);
      return Math.max(0, 1 - area);
    };
  }
  if (id.startsWith("beam-")) {
    // Scan lines whose thickness follows darkness and whose position bends with brightness.
    const vertical = id === "beam-v";
    return (x, y, v) => {
      const along = vertical ? x + ox : y + oy;
      const phase = frac((along + v * cell * 0.75) / cell);
      return 1 - Math.abs(2 * phase - 1);
    };
  }
  return () => 0.5;
}

// ---------------------------------------------------------------- pre-processing

interface AlphaMask {
  data: Pixels["data"];
  stride: 1 | 4;
  offset: 0 | 3;
}

function* boxBlur(buf: Uint8ClampedArray, w: number, h: number, radius: number, mask?: AlphaMask): Steps<void> {
  const r = Math.round(radius);
  if (r < 1) return;
  const tmp = new Float32Array(Math.max(w, h));
  const win = 2 * r + 1;
  const maskData = mask?.data;
  const alphaStride = mask?.stride ?? 1;
  const alphaOffset = mask?.offset ?? 0;

  for (let c = 0; c < 3; c++) {
    for (let axis = 0; axis < 2; axis++) {
      const length = axis === 0 ? w : h;
      const stride = axis === 0 ? 1 : w;
      const lines = axis === 0 ? h : w;
      const lineStride = axis === 0 ? w : 1;
      const last = length - 1;
      const interior = Math.min(r, last);
      for (let line = 0; line < lines; line++) {
        const first = line * lineStride;
        const final = first + last * stride;
        const rgbStart = first * 3 + c;
        const rgbStride = stride * 3;
        const rgbEnd = final * 3 + c;
        const repeatedEnd = Math.max(0, r - last);
        if (!maskData) {
          let sum = (r + 1) * buf[rgbStart]! + repeatedEnd * buf[rgbEnd]!;
          for (let start = 1; start < interior + 1; start += CHECKPOINT) {
            yield;
            const end = Math.min(start + CHECKPOINT, interior + 1);
            for (let i = start; i < end; i++) {
              sum += buf[rgbStart + i * rgbStride]!;
            }
          }
          for (let start = 0; start < length; start += CHECKPOINT) {
            yield;
            const end = Math.min(start + CHECKPOINT, length);
            for (let i = start; i < end; i++) {
              tmp[i] = sum / win;
              sum += buf[rgbStart + Math.min(last, i + r + 1) * rgbStride]!
                - buf[rgbStart + Math.max(0, i - r) * rgbStride]!;
            }
          }
        } else {
          const left = (r + 1) * maskData[first * alphaStride + alphaOffset]!;
          const right = repeatedEnd * maskData[final * alphaStride + alphaOffset]!;
          let sum = left * buf[rgbStart]! + right * buf[rgbEnd]!, weight = left + right;
          for (let start = 1; start < interior + 1; start += CHECKPOINT) {
            yield;
            const end = Math.min(start + CHECKPOINT, interior + 1);
            for (let i = start; i < end; i++) {
              const at = first + i * stride;
              const a = maskData[at * alphaStride + alphaOffset]!;
              sum += a * buf[at * 3 + c]!;
              weight += a;
            }
          }
          for (let start = 0; start < length; start += CHECKPOINT) {
            yield;
            const end = Math.min(start + CHECKPOINT, length);
            for (let i = start; i < end; i++) {
              tmp[i] = weight > 0 ? sum / weight : buf[rgbStart + i * rgbStride]!;
              const add = first + Math.min(last, i + r + 1) * stride;
              const remove = first + Math.max(0, i - r) * stride;
              const addAlpha = maskData[add * alphaStride + alphaOffset]!;
              const removeAlpha = maskData[remove * alphaStride + alphaOffset]!;
              sum += addAlpha * buf[add * 3 + c]! - removeAlpha * buf[remove * 3 + c]!;
              weight += addAlpha - removeAlpha;
            }
          }
        }
        for (let start = 0; start < length; start += CHECKPOINT) {
          yield;
          const end = Math.min(start + CHECKPOINT, length);
          for (let i = start; i < end; i++) {
            buf[rgbStart + i * rgbStride] = tmp[i]!;
          }
        }
      }
    }
  }
}

function medianOfThree(a: number, b: number, c: number): number {
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
}

function* median3(buf: Uint8ClampedArray, w: number, h: number, amount: number, alpha?: Uint8ClampedArray): Steps<void> {
  // Keep the original previous, current and next rows while updating the buffer in place.
  const rowBytes = w * 3;
  let top = new Uint8ClampedArray(rowBytes);
  let mid = new Uint8ClampedArray(rowBytes);
  let bot = new Uint8ClampedArray(rowBytes);
  mid.set(buf.subarray(0, rowBytes));
  top.set(mid);
  for (let y = 0; y < h; y++) {
    const prev = Math.max(0, y - 1) * w;
    const row = y * w;
    const next = Math.min(h - 1, y + 1) * w;
    if (y + 1 < h) bot.set(buf.subarray(next * 3, next * 3 + rowBytes));
    else bot.set(mid);

    for (let x = 0; x < w; x++) {
      if ((x & CHECKPOINT_MASK) === 0) yield;
      const l = Math.max(0, x - 1), r = Math.min(w - 1, x + 1);
      const j = x * 3;
      if (alpha && alpha[row + x] === 0) continue;
      const hasAlpha = !!alpha;
      const tl = !hasAlpha || alpha[prev + l] !== 0, tc = !hasAlpha || alpha[prev + x] !== 0, tr = !hasAlpha || alpha[prev + r] !== 0;
      const ml = !hasAlpha || alpha[row + l] !== 0, mr = !hasAlpha || alpha[row + r] !== 0;
      const bl = !hasAlpha || alpha[next + l] !== 0, bc = !hasAlpha || alpha[next + x] !== 0, br = !hasAlpha || alpha[next + r] !== 0;
      for (let c = 0; c < 3; c++) {
        const own = mid[j + c]!;
        const a = tl ? top[l * 3 + c]! : own, b = tc ? top[j + c]! : own, d = tr ? top[r * 3 + c]! : own;
        const e = ml ? mid[l * 3 + c]! : own, f = mr ? mid[r * 3 + c]! : own;
        const g = bl ? bot[l * 3 + c]! : own, i = bc ? bot[j + c]! : own, k = br ? bot[r * 3 + c]! : own;
        const low = Math.max(Math.min(a, b, d), Math.min(e, own, f), Math.min(g, i, k));
        const high = Math.min(Math.max(a, b, d), Math.max(e, own, f), Math.max(g, i, k));
        const center = medianOfThree(medianOfThree(a, b, d), medianOfThree(e, own, f), medianOfThree(g, i, k));
        buf[row * 3 + j + c] = own + (medianOfThree(low, center, high) - own) * amount;
      }
    }
    const oldTop = top;
    top = mid;
    mid = bot;
    bot = oldTop;
  }
}

export function levelsLut(l: Levels, invert: boolean): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256);
  const span = Math.max(1, l.inWhite - l.inBlack);
  const g = 1 / Math.max(0.1, l.gamma);
  for (let i = 0; i < 256; i++) {
    let v = Math.min(1, Math.max(0, (i - l.inBlack) / span));
    v = Math.pow(v, g);
    v = (l.outBlack + v * (l.outWhite - l.outBlack)) / 255;
    if (invert) v = 1 - v;
    lut[i] = Math.round(v * 255);
  }
  return lut;
}

export interface Prepared {
  w: number;
  h: number;
  rgb: Uint8ClampedArray;
  alpha: Uint8ClampedArray;
  pixelSize: number;
  o: RenderOptions;
}

/** Downsamples by pixelSize (alpha-weighted box average) and applies denoise, blur, sharpen and levels. */
export function prepare(src: Pixels, opts: Partial<RenderOptions>): Prepared {
  const { hasTransparency: _, ...prepared } = finish(prepareSteps(src, opts));
  return prepared;
}

function* prepareSteps(src: Pixels, opts: Partial<RenderOptions>): Steps<Prepared & { hasTransparency: boolean }> {
  pixelCount(src);
  const o: RenderOptions = { ...DEFAULTS, ...opts, levels: { ...DEFAULT_LEVELS, ...opts.levels } };
  checkRenderOptions(o);
  const { data, width: W, height: H, components: C } = src;
  const p = Math.max(1, Math.round(o.pixelSize));
  const w = Math.ceil(W / p);
  const h = Math.ceil(H / p);
  const rgb = new Uint8ClampedArray(w * h * 3);
  const alpha = new Uint8ClampedArray(w * h);
  let hasTransparency = false;

  if (p === 1) {
    for (let start = 0; start < alpha.length; start += CHECKPOINT) {
      yield;
      const end = Math.min(start + CHECKPOINT, alpha.length);
      if (C === 3) {
        rgb.set(data.subarray(start * 3, end * 3), start * 3);
        alpha.fill(255, start, end);
      } else {
        for (let i = start; i < end; i++) {
          const a = data[i * 4 + 3]!;
          alpha[i] = a;
          if (a !== 255) hasTransparency = true;
          if (a === 0) continue;
          rgb[i * 3] = data[i * 4]!;
          rgb[i * 3 + 1] = data[i * 4 + 1]!;
          rgb[i * 3 + 2] = data[i * 4 + 2]!;
        }
      }
    }
  } else {
    let visited = 0;
    for (let by = 0; by < h; by++) {
      const y0 = by * p, y1 = Math.min(H, y0 + p);
      for (let bx = 0; bx < w; bx++) {
        const j = by * w + bx;
        if ((j & CHECKPOINT_MASK) === 0) yield;
        const x0 = bx * p, x1 = Math.min(W, x0 + p);
        let r = 0, g = 0, b = 0, as = 0, count = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            if ((visited++ & CHECKPOINT_MASK) === 0) yield;
            const i = (y * W + x) * C;
            const a = C === 4 ? (data[i + 3] ?? 0) : 255;
            r += (data[i] ?? 0) * a; g += (data[i + 1] ?? 0) * a; b += (data[i + 2] ?? 0) * a;
            as += a; count++;
          }
        }
        if (as > 0) {
          rgb[j * 3] = r / as; rgb[j * 3 + 1] = g / as; rgb[j * 3 + 2] = b / as;
          alpha[j] = Math.max(1, as / count);
        }
        if (as !== 255 * count) hasTransparency = true;
      }
    }
  }

  const mask = hasTransparency ? { data: alpha, stride: 1, offset: 0 } as const : undefined;
  if (o.denoise > 0) yield* median3(rgb, w, h, o.denoise, mask?.data);
  if (o.blur > 0) {
    yield* boxBlur(rgb, w, h, o.blur, mask);
    yield* boxBlur(rgb, w, h, o.blur, mask);
  }
  if (o.sharpen > 0) {
    const soft = new Uint8ClampedArray(rgb.length);
    for (let start = 0; start < rgb.length; start += CHECKPOINT) {
      yield;
      soft.set(rgb.subarray(start, start + CHECKPOINT), start);
    }
    yield* boxBlur(soft, w, h, 1, mask);
    for (let i = 0; i < rgb.length; i++) {
      if ((i & CHECKPOINT_MASK) === 0) yield;
      const v = rgb[i]!;
      rgb[i] = v + o.sharpen * (v - soft[i]!);
    }
  }
  const lut = levelsLut(o.levels, o.invert);
  if (lut.some((value, i) => value !== i)) {
    for (let start = 0; start < rgb.length; start += CHECKPOINT) {
      yield;
      const end = Math.min(start + CHECKPOINT, rgb.length);
      for (let i = start; i < end; i++) rgb[i] = lut[rgb[i]!]!;
    }
  }

  return { w, h, rgb, alpha, pixelSize: p, o, hasTransparency };
}

/** Replaces each cell×cell block (aligned to the pattern origin) with its average color. */
function* cellAverage(rgb: Uint8ClampedArray, alpha: Uint8ClampedArray, w: number, h: number, cell: number, ox: number, oy: number): Steps<void> {
  const c = Math.max(2, Math.round(cell));
  const offX = mod(-Math.round(ox), c), offY = mod(-Math.round(oy), c);
  let visited = 0;
  for (let y0 = offY - c; y0 < h; y0 += c) {
    for (let x0 = offX - c; x0 < w; x0 += c) {
      const ys = Math.max(0, y0), ye = Math.min(h, y0 + c), xs = Math.max(0, x0), xe = Math.min(w, x0 + c);
      if (ys >= ye || xs >= xe) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) {
        const j = y * w + x;
        if ((visited++ & CHECKPOINT_MASK) === 0) yield;
        if (alpha[j] === 0) continue;
        r += rgb[j * 3] ?? 0; g += rgb[j * 3 + 1] ?? 0; b += rgb[j * 3 + 2] ?? 0; n++;
      }
      if (!n) continue;
      for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) {
        const j = y * w + x;
        if ((visited++ & CHECKPOINT_MASK) === 0) yield;
        rgb[j * 3] = r / n; rgb[j * 3 + 1] = g / n; rgb[j * 3 + 2] = b / n;
      }
    }
  }
}

// ---------------------------------------------------------------- scalar dithering (mono, tone, rgb)

function checkDitherPlanes(w: number, h: number, length: number, channels: number, alphaLength: number): void {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1) {
    throw new RangeError("Dither plane dimensions must be positive integers.");
  }
  const count = w * h;
  if (!Number.isSafeInteger(count) || length !== count * channels || alphaLength !== count) {
    throw new RangeError("Dither plane lengths must match width × height.");
  }
}

export function ditherScalar(plane: Uint8ClampedArray, w: number, h: number, levels: number, alpha: Uint8ClampedArray, o: RenderOptions): Uint8Array {
  checkDitherPlanes(w, h, plane.length, 1, alpha.length);
  range("Dither levels", levels, 2, 256);
  if (!Number.isInteger(levels)) throw new RangeError("Dither levels must be an integer.");
  return finish(ditherScalarSteps(plane, w, h, levels, alpha, o));
}

function* ditherScalarSteps(plane: Uint8ClampedArray, w: number, h: number, levels: number, alpha: Uint8ClampedArray, o: RenderOptions): Steps<Uint8Array> {
  const out = new Uint8Array(w * h);
  const L1 = Math.max(1, levels - 1);
  const step = 255 / L1;
  const s = o.strength;
  const kernel = Object.prototype.hasOwnProperty.call(KERNELS, o.algorithm) ? KERNELS[o.algorithm] : undefined;

  if (kernel) {
    const rows: [Float32Array, Float32Array, Float32Array] = [new Float32Array(w), new Float32Array(w), new Float32Array(w)];
    const taps = kernel.taps;
    for (let y = 0; y < h; y++) {
      const reverse = o.serpentine && (y & 1) === 1;
      const dir = reverse ? -1 : 1;
      const err0 = rows[0];
      for (let start = 0; start < w; start += CHECKPOINT) {
        yield;
        const end = Math.min(start + CHECKPOINT, w);
        for (let i = start; i < end; i++) {
          const x = reverse ? w - 1 - i : i;
          const idx = y * w + x;
          if (alpha[idx] === 0) continue;
          const v = plane[idx]! + err0[x]!;
          let q = Math.round(v / step);
          q = q < 0 ? 0 : q > L1 ? L1 : q;
          out[idx] = q;
          const e = ((v - q * step) * s) / kernel.div;
          for (let j = 0; j < taps.length; j++) {
            const tap = taps[j]!;
            const xx = x + tap[0] * dir;
            if (xx < 0 || xx >= w) continue;
            const row = rows[tap[1]]!;
            const wt = tap[2];
            row[xx] = row[xx]! + e * wt;
          }
        }
      }
      err0.fill(0);
      rows[0] = rows[1];
      rows[1] = rows[2];
      rows[2] = err0;
    }
    return out;
  }

  const t = yield* thresholdSteps(o);
  for (let y = 0; y < h; y++) {
    for (let start = 0; start < w; start += CHECKPOINT) {
      yield;
      const end = Math.min(start + CHECKPOINT, w);
      for (let x = start; x < end; x++) {
        const idx = y * w + x;
        const pv = plane[idx]!;
        const v = pv / step;
        const base = Math.floor(v);
        const th = 0.5 + (t(x, y, pv / 255) - 0.5) * s;
        const q = base + (v - base > th ? 1 : 0);
        out[idx] = q > L1 ? L1 : q;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- palette dithering (indexed)

export function makeNearest(palette: RGB[]): (r: number, g: number, b: number) => number {
  checkPalette(palette, NO_COLOR);
  const n = palette.length;
  if (n === 0) return () => NO_COLOR;
  if (n === 1) return () => 0;

  // Cache exact byte triples in a fixed-size table. Collisions only cause a fresh lookup.
  const keys = new Uint32Array(1 << 16);
  const indices = new Uint16Array(keys.length);

  // A cube can share an entry only if distance bounds prove that every byte triple in it has the
  // same winner. Where palette colors compete, fall back to the full 24-bit key.
  const cubes = new Uint32Array(1 << 18);
  const ambiguous = NO_COLOR + 1;
  return (r, g, b) => {
    const byteRGB = ((r | g | b) >>> 8) === 0 && (r | 0) === r && (g | 0) === g && (b | 0) === b;
    const cube = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    const shared = byteRGB ? cubes[cube]! : ambiguous;
    if (shared > 0 && shared !== ambiguous) return shared - 1;

    const key = ((r << 16) | (g << 8) | b) + 1;
    const slot = Math.imul(key, 0x9e3779b1) >>> 16;
    if (byteRGB && keys[slot] === key) return indices[slot]!;

    let best = 0, bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const c = palette[i]!;
      const rm = (r + c[0]) / 2;
      const dr = r - c[0], dg = g - c[1], db = b - c[2];
      const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
        if (d === 0) break;
      }
    }
    if (byteRGB) {
      keys[slot] = key;
      indices[slot] = best;
      if (shared === 0) {
        const loR = r & 252, loG = g & 252, loB = b & 252;
        const hiR = loR + 3, hiG = loG + 3, hiB = loB + 3;
        const c = palette[best]!;
        const dr = Math.max(c[0] - loR, hiR - c[0]);
        const dg = Math.max(c[1] - loG, hiG - c[1]);
        const db = Math.max(c[2] - loB, hiB - c[2]);
        const upper = (2 + (hiR + c[0]) / 512) * dr * dr + 4 * dg * dg + (2 + (510 - loR - c[0]) / 512) * db * db;
        cubes[cube] = best + 1;
        for (let i = 0; i < n; i++) {
          if (i === best) continue;
          const other = palette[i]!;
          const rMin = Math.max(0, loR - other[0], other[0] - hiR);
          const gMin = Math.max(0, loG - other[1], other[1] - hiG);
          const bMin = Math.max(0, loB - other[2], other[2] - hiB);
          const lower = (2 + (loR + other[0]) / 512) * rMin * rMin + 4 * gMin * gMin
            + (2 + (510 - hiR - other[0]) / 512) * bMin * bMin;
          if (lower <= upper + 1e-9) { cubes[cube] = ambiguous; break; }
        }
      }
    }
    return best;
  };
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

export function ditherPalette(rgb: Uint8ClampedArray, w: number, h: number, palette: RGB[], alpha: Uint8ClampedArray, o: RenderOptions): Uint8Array {
  checkDitherPlanes(w, h, rgb.length, 3, alpha.length);
  return finish(ditherPaletteSteps(rgb, w, h, palette, alpha, o));
}

function* ditherPaletteSteps(rgb: Uint8ClampedArray, w: number, h: number, palette: RGB[], alpha: Uint8ClampedArray, o: RenderOptions): Steps<Uint8Array> {
  checkPalette(palette, MAX_INDEXED_COLORS);
  if (palette.length === 0) throw new RangeError("Indexed dithering requires a palette.");
  const out = new Uint8Array(w * h);
  const nearest = makeNearest(palette);
  const kernel = Object.prototype.hasOwnProperty.call(KERNELS, o.algorithm) ? KERNELS[o.algorithm] : undefined;
  const s = o.strength;

  if (kernel) {
    const rows: [Float32Array, Float32Array, Float32Array] = [new Float32Array(w * 3), new Float32Array(w * 3), new Float32Array(w * 3)];
    const taps = kernel.taps;
    for (let y = 0; y < h; y++) {
      const reverse = o.serpentine && (y & 1) === 1;
      const dir = reverse ? -1 : 1;
      const e0 = rows[0];
      for (let start = 0; start < w; start += CHECKPOINT) {
        yield;
        const end = Math.min(start + CHECKPOINT, w);
        for (let i = start; i < end; i++) {
          const x = reverse ? w - 1 - i : i;
          const idx = y * w + x;
          if (alpha[idx] === 0) continue;
          const r = clamp255(rgb[idx * 3]! + e0[x * 3]!);
          const g = clamp255(rgb[idx * 3 + 1]! + e0[x * 3 + 1]!);
          const b = clamp255(rgb[idx * 3 + 2]! + e0[x * 3 + 2]!);
          const k = nearest(r | 0, g | 0, b | 0);
          out[idx] = k;
          const color = palette[k]!;
          const er = ((r - color[0]) * s) / kernel.div;
          const eg = ((g - color[1]) * s) / kernel.div;
          const eb = ((b - color[2]) * s) / kernel.div;
          for (let j = 0; j < taps.length; j++) {
            const tap = taps[j]!;
            const xx = x + tap[0] * dir;
            if (xx < 0 || xx >= w) continue;
            const row = rows[tap[1]]!;
            const wt = tap[2];
            row[xx * 3] = row[xx * 3]! + er * wt;
            row[xx * 3 + 1] = row[xx * 3 + 1]! + eg * wt;
            row[xx * 3 + 2] = row[xx * 3 + 2]! + eb * wt;
          }
        }
      }
      e0.fill(0);
      rows[0] = rows[1];
      rows[1] = rows[2];
      rows[2] = e0;
    }
    return out;
  }

  const t = yield* thresholdSteps(o);
  const spread = (255 / Math.cbrt(palette.length)) * s;
  for (let y = 0; y < h; y++) {
    for (let start = 0; start < w; start += CHECKPOINT) {
      yield;
      const end = Math.min(start + CHECKPOINT, w);
      for (let x = start; x < end; x++) {
        const idx = y * w + x;
        const r = rgb[idx * 3] ?? 0, g = rgb[idx * 3 + 1] ?? 0, b = rgb[idx * 3 + 2] ?? 0;
        const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        const off = (0.5 - t(x, y, lum)) * spread;
        out[idx] = nearest(clamp255(r + off) | 0, clamp255(g + off) | 0, clamp255(b + off) | 0);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- palette extraction

/** Median cut followed by a few k-means passes. Returns up to n colors from opaque pixels, dark to light. */
export function extractPalette(rgb: Uint8ClampedArray, alpha: Uint8ClampedArray, n: number): RGB[] {
  checkPaletteSize(n);
  if (rgb.length !== alpha.length * 3) throw new RangeError("RGB and alpha plane lengths must match.");
  const total = alpha.length;
  // Keep the existing sampling phase and count.
  const stride = Math.max(1, Math.floor(total / 60000));
  const samples: number[] = [];
  for (let i = 0; i < total; i += stride) {
    if ((alpha[i] ?? 0) < 128) continue;
    samples.push(rgb[i * 3] ?? 0, rgb[i * 3 + 1] ?? 0, rgb[i * 3 + 2] ?? 0);
  }
  const count = samples.length / 3;
  if (count === 0) return n === 1 ? [[0, 0, 0]] : [[0, 0, 0], [255, 255, 255]];
  const sample = (i: number, c: number) => samples[i * 3 + c] ?? 0;

  const boxRange = (idx: number[]) => {
    const lo = [255, 255, 255], hi = [0, 0, 0];
    for (const i of idx) for (let c = 0; c < 3; c++) {
      const v = sample(i, c);
      if (v < (lo[c] ?? 255)) lo[c] = v;
      if (v > (hi[c] ?? 0)) hi[c] = v;
    }
    const ranges = [0, 1, 2].map((c) => (hi[c] ?? 0) - (lo[c] ?? 0));
    const channel = ranges.indexOf(Math.max(...ranges));
    return { channel, range: ranges[channel] ?? 0 };
  };

  const boxes: number[][] = [Array.from({ length: count }, (_, i) => i)];
  while (boxes.length < n) {
    let pick = -1, pickScore = 0, pickChannel = 0;
    boxes.forEach((idx, bi) => {
      if (idx.length < 2) return;
      const { channel, range } = boxRange(idx);
      const score = range * Math.sqrt(idx.length);
      if (score > pickScore) { pickScore = score; pick = bi; pickChannel = channel; }
    });
    const chosen = boxes[pick];
    if (pick < 0 || !chosen) break;
    const idx = chosen.sort((a, b) => sample(a, pickChannel) - sample(b, pickChannel));
    const mid = idx.length >> 1;
    boxes.splice(pick, 1, idx.slice(0, mid), idx.slice(mid));
  }

  let centers: [number, number, number][] = boxes.map((idx) => {
    let r = 0, g = 0, b = 0;
    for (const i of idx) { r += sample(i, 0); g += sample(i, 1); b += sample(i, 2); }
    return [r / idx.length, g / idx.length, b / idx.length];
  });

  for (let iter = 0; iter < 6; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0] as [number, number, number, number]);
    for (let i = 0; i < count; i++) {
      const r = sample(i, 0), g = sample(i, 1), b = sample(i, 2);
      let best = 0, bestD = Infinity;
      for (let k = 0; k < centers.length; k++) {
        const center = centers[k]!;
        const dr = r - center[0], dg = g - center[1], db = b - center[2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) { bestD = d; best = k; }
      }
      const acc = sums[best];
      if (acc) { acc[0] += r; acc[1] += g; acc[2] += b; acc[3]++; }
    }
    centers = centers.map((c, k) => {
      const [sr, sg, sb, sn] = sums[k] ?? [0, 0, 0, 0];
      return sn ? [sr / sn, sg / sn, sb / sn] : c;
    });
  }

  const seen = new Set<string>();
  const out: RGB[] = [];
  for (const c of centers) {
    const v: RGB = [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])];
    const key = v.join(",");
    if (!seen.has(key)) { seen.add(key); out.push(v); }
  }
  out.sort((a, b) => luminance(a) - luminance(b));
  return out;
}

export function autoPalette(src: Pixels, opts: Partial<RenderOptions>, n: number): RGB[] {
  checkPaletteSize(n);
  const { rgb, alpha } = prepare(src, { ...opts, pixelSize: 1, blur: 0, sharpen: 0 });
  return extractPalette(rgb, alpha, n);
}

/** 256-bin luminance histogram of the opaque pixels. */
export function histogram(src: Pixels): number[] {
  const bins = new Array<number>(256).fill(0);
  const { data, components: C } = src;
  const n = pixelCount(src);
  const stride = Math.max(1, Math.floor(n / 200000));
  for (let i = 0; i < n; i += stride) {
    const j = i * C;
    if (C === 4 && (data[j + 3] ?? 0) < 128) continue;
    const bin = Math.round(luminance([data[j] ?? 0, data[j + 1] ?? 0, data[j + 2] ?? 0]));
    bins[bin] = (bins[bin] ?? 0) + 1;
  }
  return bins;
}

// ---------------------------------------------------------------- render

/** The colors a render can produce, used to snap rounded edges back onto them. */
export function outputColors(o: RenderOptions): RGB[] {
  checkOutputOptions(o);
  if (o.mode === "indexed") return o.palette && o.palette.length ? o.palette : [[0, 0, 0], [255, 255, 255]];
  if (o.mode === "rgb") {
    const L = Math.max(2, Math.round(o.rgbLevels));
    const vals = Array.from({ length: L }, (_, k) => Math.round((k * 255) / (L - 1)));
    const out: RGB[] = [];
    for (const r of vals) for (const g of vals) for (const b of vals) out.push([r, g, b]);
    return out;
  }
  const L = o.mode === "mono" ? 2 : Math.max(2, Math.round(o.steps));
  return Array.from({ length: L }, (_, k) => {
    const t = k / (L - 1);
    const mix = (c: 0 | 1 | 2) => Math.round(o.dark[c] + (o.light[c] - o.dark[c]) * t);
    return [mix(0), mix(1), mix(2)] as RGB;
  });
}

export function render(src: Pixels, opts: Partial<RenderOptions>): Pixels {
  return finish(renderSteps(src, opts));
}

/** Runs the same pipeline as render while yielding to timers. Rejects with AbortError on cancellation. */
export async function renderAsync(src: Pixels, opts: Partial<RenderOptions>, isCancelled?: () => boolean): Promise<Pixels> {
  const checkCancellation = () => {
    if (isCancelled?.()) {
      const error = new Error("Render cancelled.");
      error.name = "AbortError";
      throw error;
    }
  };
  checkCancellation();
  const steps = renderSteps(src, opts);
  let deadline = Date.now() + 12;
  let next = steps.next();
  while (!next.done) {
    checkCancellation();
    if (Date.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      checkCancellation();
      deadline = Date.now() + 12;
    }
    next = steps.next();
  }
  checkCancellation();
  return next.value;
}

function* renderSteps(src: Pixels, opts: Partial<RenderOptions>): Steps<Pixels> {
  const { w, h, rgb, alpha, pixelSize: p, o, hasTransparency } = yield* prepareSteps(src, opts);
  if (algorithmInfo(o.algorithm).family === "mosaic") {
    yield* cellAverage(rgb, alpha, w, h, o.cell, o.originX, o.originY);
  }

  const colors = o.mode === "rgb" && (p === 1 || o.edge !== "rounded") ? [] : outputColors(o);
  const work = new Uint8ClampedArray(w * h * 3);

  if (o.mode === "indexed") {
    const idx = yield* ditherPaletteSteps(rgb, w, h, colors, alpha, o);
    yield* applyColors(idx, colors, work);
  } else if (o.mode === "rgb") {
    const L = Math.round(o.rgbLevels);
    const values = Uint8Array.from({ length: L }, (_, i) => Math.round(i * 255 / (L - 1)));
    const plane = new Uint8ClampedArray(w * h);
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < plane.length; i++) {
        if ((i & CHECKPOINT_MASK) === 0) yield;
        plane[i] = rgb[i * 3 + c]!;
      }
      const q = yield* ditherScalarSteps(plane, w, h, L, alpha, o);
      for (let i = 0; i < q.length; i++) {
        if ((i & CHECKPOINT_MASK) === 0) yield;
        work[i * 3 + c] = values[q[i]!]!;
      }
    }
  } else {
    const plane = new Uint8ClampedArray(w * h);
    for (let i = 0; i < plane.length; i++) {
      if ((i & CHECKPOINT_MASK) === 0) yield;
      const j = i * 3;
      plane[i] = 0.2126 * rgb[j]! + 0.7152 * rgb[j + 1]! + 0.0722 * rgb[j + 2]!;
    }
    const q = yield* ditherScalarSteps(plane, w, h, colors.length, alpha, o);
    yield* applyColors(q, colors, work);
  }

  return yield* upscale(src, work, alpha, w, h, p, o, colors, hasTransparency);
}

function* applyColors(indices: Uint8Array, colors: RGB[], work: Uint8ClampedArray): Steps<void> {
  for (let start = 0; start < indices.length; start += CHECKPOINT) {
    yield;
    const end = Math.min(start + CHECKPOINT, indices.length);
    for (let i = start; i < end; i++) {
      const color = colors[indices[i]!]!;
      const j = i * 3;
      work[j] = color[0];
      work[j + 1] = color[1];
      work[j + 2] = color[2];
    }
  }
}

function* upscale(src: Pixels, work: Uint8ClampedArray, alpha: Uint8ClampedArray, w: number, h: number, p: number, o: RenderOptions, colors: RGB[], hasTransparency: boolean): Steps<Pixels> {
  const { data, width: W, height: H, components: C } = src;
  if (p === 1 && C === 3) {
    return { data: new Uint8Array(work.buffer, work.byteOffset, work.byteLength), width: W, height: H, components: C };
  }
  const out = new Uint8Array(W * H * C);
  if (p === 1 && C === 4) {
    const threshold = o.alphaThreshold;
    for (let start = 0; start < W * H; start += CHECKPOINT) {
      yield;
      const end = Math.min(start + CHECKPOINT, W * H);
      for (let i = start; i < end; i++) {
        const j = i * 4, k = i * 3;
        out[j] = work[k]!;
        out[j + 1] = work[k + 1]!;
        out[j + 2] = work[k + 2]!;
        const a = data[j + 3]!;
        out[j + 3] = threshold > 0 ? (a >= threshold ? 255 : 0) : a;
      }
    }
    return { data: out, width: W, height: H, components: C };
  }
  const smooth = p > 1 && o.edge === "soft";
  const bias = o.bleed * 96;

  // Rounded: upscale, blur by about half a block, then snap back onto the output colors.
  // The blur turns square blocks into round blobs; bleed shifts where the snap cuts.
  let rounded: Uint8ClampedArray | null = null;
  if (p > 1 && o.edge === "rounded") {
    rounded = new Uint8ClampedArray(W * H * 3);
    for (let y = 0; y < H; y++) {
      const ny = Math.min(h - 1, (y / p) | 0);
      for (let x = 0; x < W; x++) {
        if ((x & CHECKPOINT_MASK) === 0) yield;
        const j = (ny * w + Math.min(w - 1, (x / p) | 0)) * 3;
        rounded[(y * W + x) * 3] = work[j] ?? 0; rounded[(y * W + x) * 3 + 1] = work[j + 1] ?? 0; rounded[(y * W + x) * 3 + 2] = work[j + 2] ?? 0;
      }
    }
    // Three box passes approximate a Gaussian, which is round; fewer passes leave diamond shapes.
    const r = Math.max(1, Math.round(p * 0.3));
    const mask = hasTransparency && C === 4 ? { data, stride: 4, offset: 3 } as const : undefined;
    yield* boxBlur(rounded, W, H, r, mask);
    yield* boxBlur(rounded, W, H, r, mask);
    yield* boxBlur(rounded, W, H, r, mask);
    const snap = makeNearest(colors);
    const snapChunk = Math.max(1, Math.floor(CHECKPOINT * 32 / colors.length));
    for (let start = 0; start < W * H; start += snapChunk) {
      yield;
      const end = Math.min(start + snapChunk, W * H);
      for (let i = start; i < end; i++) {
        const k = snap(clamp255((rounded[i * 3] ?? 0) + bias) | 0, clamp255((rounded[i * 3 + 1] ?? 0) + bias) | 0, clamp255((rounded[i * 3 + 2] ?? 0) + bias) | 0);
        const [kr, kg, kb] = colors[k] ?? [0, 0, 0];
        rounded[i * 3] = kr; rounded[i * 3 + 1] = kg; rounded[i * 3 + 2] = kb;
      }
    }
  }

  for (let y = 0; y < H; y++) {
    const wy = (y + 0.5) / p - 0.5;
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(wy)));
    const y1 = Math.min(h - 1, y0 + 1);
    const ty = Math.min(1, Math.max(0, wy - y0));
    const ny = Math.min(h - 1, (y / p) | 0);
    for (let x = 0; x < W; x++) {
      if ((x & CHECKPOINT_MASK) === 0) yield;
      const i = (y * W + x) * C;
      const nx = Math.min(w - 1, (x / p) | 0);
      const jn = ny * w + nx;
      if (rounded) {
        const j = (y * W + x) * 3;
        out[i] = rounded[j] ?? 0; out[i + 1] = rounded[j + 1] ?? 0; out[i + 2] = rounded[j + 2] ?? 0;
      } else if (smooth) {
        const wx = (x + 0.5) / p - 0.5;
        const x0 = Math.max(0, Math.min(w - 1, Math.floor(wx)));
        const x1 = Math.min(w - 1, x0 + 1);
        const tx = Math.min(1, Math.max(0, wx - x0));
        const topLeft = y0 * w + x0, topRight = y0 * w + x1;
        const botLeft = y1 * w + x0, botRight = y1 * w + x1;
        if (hasTransparency) {
          const a = (1 - tx) * (1 - ty) * alpha[topLeft]!;
          const b = tx * (1 - ty) * alpha[topRight]!;
          const d = (1 - tx) * ty * alpha[botLeft]!;
          const e = tx * ty * alpha[botRight]!;
          const weight = a + b + d + e;
          if (weight > 0) for (let c = 0; c < 3; c++) {
            const premultiplied = work[topLeft * 3 + c]! * a + work[topRight * 3 + c]! * b
              + work[botLeft * 3 + c]! * d + work[botRight * 3 + c]! * e;
            out[i + c] = Math.round(premultiplied / weight);
          }
        } else {
          for (let c = 0; c < 3; c++) {
            const a = work[topLeft * 3 + c]!, b = work[topRight * 3 + c]!;
            const d = work[botLeft * 3 + c]!, e = work[botRight * 3 + c]!;
            out[i + c] = (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
          }
        }
      } else {
        out[i] = work[jn * 3] ?? 0; out[i + 1] = work[jn * 3 + 1] ?? 0; out[i + 2] = work[jn * 3 + 2] ?? 0;
      }
      if (C === 4) {
        const a = data[i + 3]!;
        out[i + 3] = o.alphaThreshold > 0 ? (a >= o.alphaThreshold ? 255 : 0) : a;
      }
    }
  }
  return { data: out, width: W, height: H, components: C };
}

/** Index of the nearest output color per pixel. Transparent pixels and empty palettes use NO_COLOR. */
export function separate(img: Pixels, colors: RGB[]): Uint16Array {
  const n = pixelCount(img);
  const nearest = makeNearest(colors);
  const out = new Uint16Array(n);
  const { data, components } = img;
  for (let i = 0; i < n; i++) {
    const j = i * components;
    out[i] = components === 4 && data[j + 3] === 0
      ? NO_COLOR
      : nearest(data[j]!, data[j + 1]!, data[j + 2]!);
  }
  return out;
}

/** Scales an image down with a box filter so its longest side is at most `max`. */
export function downscale(src: Pixels, max: number): Pixels {
  pixelCount(src);
  range("max", max, 1, Number.MAX_SAFE_INTEGER);
  const k = Math.max(src.width, src.height) / max;
  if (k <= 1) return src;
  const w = Math.max(1, Math.round(src.width / k)), h = Math.max(1, Math.round(src.height / k));
  const C = src.components;
  const out = new Uint8Array(w * h * C);
  for (let y = 0; y < h; y++) {
    const ys = Math.floor(y * k), ye = y === h - 1 ? src.height : Math.max(ys + 1, Math.floor((y + 1) * k));
    for (let x = 0; x < w; x++) {
      const xs = Math.floor(x * k), xe = x === w - 1 ? src.width : Math.max(xs + 1, Math.floor((x + 1) * k));
      let r = 0, g = 0, b = 0, weight = 0, n = 0;
      for (let yy = ys; yy < ye && yy < src.height; yy++) for (let xx = xs; xx < xe && xx < src.width; xx++) {
        const j = (yy * src.width + xx) * C;
        const a = C === 4 ? src.data[j + 3]! : 1;
        r += src.data[j]! * a;
        g += src.data[j + 1]! * a;
        b += src.data[j + 2]! * a;
        weight += a;
        n++;
      }
      const i = (y * w + x) * C;
      if (weight > 0) {
        out[i] = r / weight;
        out[i + 1] = g / weight;
        out[i + 2] = b / weight;
      }
      if (C === 4) out[i + 3] = weight / n;
    }
  }
  return { data: out, width: w, height: h, components: C };
}
