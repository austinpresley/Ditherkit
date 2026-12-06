import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { promisify } from "node:util";
import * as engine from "../src/index.ts";
import type { Pixels, RGB } from "../src/index.ts";

const { DEFAULTS, autoPalette, base64, downscale, encodePng, extractPalette, makeNearest, outputColors, parseAco, parseAse, prepare, render, separate } = engine;

function rgba(width: number, height: number, bytes: number[]): Pixels {
  return { width, height, components: 4, data: Uint8Array.from(bytes) };
}

test("nearest color uses all eight bits in each channel and keeps the first tie", () => {
  const colors: RGB[] = [[10, 10, 10], [11, 10, 10], [11, 10, 10]];
  const nearest = makeNearest(colors);
  assert.equal(nearest(10, 10, 10), 0);
  assert.equal(nearest(11, 10, 10), 1);

  const reversed = makeNearest(colors);
  assert.equal(reversed(11, 10, 10), 1);
  assert.equal(reversed(10, 10, 10), 0);
  assert.equal(makeNearest([[0, 0, 0], [0, 2, 0]])(0, 1, 0), 0);

  const img = rgba(2, 1, [10, 10, 10, 255, 11, 10, 10, 255]);
  assert.deepEqual(render(img, { mode: "indexed", algorithm: "threshold", palette: colors }).data, img.data);
});

test("separation handles colors at and above index 255 and reserves alpha zero", () => {
  const colors = outputColors({ ...DEFAULTS, mode: "rgb", rgbLevels: 8 });
  const img = rgba(3, 1, [...colors[255]!, 255, ...colors[511]!, 1, 0, 0, 0, 0]);
  assert.equal(engine.NO_COLOR, 65535);
  assert.deepEqual(separate(img, colors), Uint16Array.of(255, 511, 65535));
  assert.deepEqual(separate(img, []), new Uint16Array(3).fill(65535));

  const palette: RGB[] = Array.from({ length: 256 }, (_, i) => [i, 0, 0]);
  const indexed = rgba(2, 1, [254, 0, 0, 255, 255, 0, 0, 255]);
  assert.deepEqual(render(indexed, { mode: "indexed", palette }).data, indexed.data);
});

test("bad image shapes and allocation-driving options throw before rendering", () => {
  const img = rgba(1, 1, [5, 6, 7, 255]);
  assert.throws(() => render({ ...img, width: 2 }, {}), /pixel|length/i);
  assert.throws(() => render({ ...img, height: 1.5 }, {}), /height|dimension/i);
  assert.throws(() => encodePng({ ...img, data: img.data.subarray(1) }), /pixel|length/i);
  assert.throws(() => downscale(img, NaN), /max/i);
  for (const blur of [NaN, Infinity, -1, 1e9]) assert.throws(() => render(img, { blur }), /blur/);
  for (const rgbLevels of [NaN, Infinity, 1, 257]) assert.throws(() => render(img, { mode: "rgb", rgbLevels }), /rgbLevels/);
  assert.throws(() => render(img, { mode: "tone", steps: 257 }), /steps/);
  assert.throws(() => render(img, { mode: "indexed", palette: Array(257).fill([0, 0, 0]) }), /palette/i);
  assert.throws(() => render(img, { mode: "indexed", palette: [[0, NaN, 0]] }), /palette/i);
  assert.throws(() => autoPalette(img, {}, Infinity), /palette/i);
  assert.throws(() => extractPalette(new Uint8ClampedArray(4), new Uint8ClampedArray(1), 2), /length/i);
  assert.doesNotThrow(() => render(img, { blur: 20, mode: "tone", steps: 256, pixelSize: 133 }));
});

test("looks up only actual diffusion kernels and rejects oversized threshold tables", () => {
  const img = rgba(1, 1, [255, 255, 255, 255]);
  assert.deepEqual(render(img, { algorithm: "constructor" }).data, render(img, { algorithm: "threshold" }).data);
  assert.throws(() => render(img, { algorithm: "bayer-10000000" }), /size/i);
});

test("pixel blocks and edge styles preserve each source pixel's alpha", () => {
  const img = rgba(4, 1, [255, 255, 255, 0, 255, 255, 255, 1, 255, 255, 255, 128, 255, 255, 255, 255]);
  for (const edge of ["crisp", "soft", "rounded"] as const) {
    const options = { pixelSize: 2, edge };
    const out = render(img, options);
    assert.deepEqual(out.data.filter((_, i) => i % 4 === 3), Uint8Array.of(0, 1, 128, 255));
    assert.deepEqual(Array.from(out.data.slice(4, 7)), [255, 255, 255]);
    const cut = render(img, { ...options, alphaThreshold: 128 });
    assert.deepEqual(cut.data.filter((_, i) => i % 4 === 3), Uint8Array.of(0, 0, 255, 255));
  }

  const faint = rgba(4, 1, [0, 0, 0, 0, 255, 255, 255, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(render(faint, { pixelSize: 4 }).data.slice(4, 8), Uint8Array.of(255, 255, 255, 1));
});

test("transparent neighbors do not darken a constant visible color", () => {
  const img = rgba(5, 1, [0, 0, 0, 0, 5, 150, 7, 0, 240, 240, 240, 255, 180, 1, 2, 0, 255, 255, 255, 0]);
  for (const options of [{ denoise: 1 }, { blur: 2 }, { sharpen: 2 }]) {
    assert.deepEqual(prepare(img, options).rgb.slice(6, 9), Uint8ClampedArray.of(240, 240, 240));
  }
  for (const edge of ["soft", "rounded"] as const) {
    const out = render(img, { pixelSize: 2, edge, algorithm: "threshold" });
    assert.deepEqual(out.data.slice(8, 12), Uint8Array.of(255, 255, 255, 255));
  }
  assert.deepEqual(downscale(img, 1).data, Uint8Array.of(240, 240, 240, 51));
});

test("mosaic averages use the same rounded origin as the threshold", () => {
  const img = rgba(3, 1, [40, 40, 40, 255, 245, 245, 245, 255, 170, 170, 170, 255]);
  const opts = { algorithm: "mosaic-square", cell: 2 };
  assert.deepEqual(render(img, { ...opts, originX: 1.4 }).data, render(img, { ...opts, originX: 1 }).data);
});

function aco(version: 1 | 2, colors: number[][]): Uint8Array<ArrayBuffer> {
  const stride = version === 1 ? 10 : 18;
  const data = new Uint8Array(4 + colors.length * stride);
  const view = new DataView(data.buffer);
  view.setUint16(0, version);
  view.setUint16(2, colors.length);
  for (const [i, color] of colors.entries()) {
    const at = 4 + i * stride;
    color.forEach((v, k) => view.setUint16(at + k * 2, v));
    if (version === 2) {
      view.setUint32(at + 10, 2);
      view.setUint16(at + 14, 65);
    }
  }
  return data;
}

test("ACO dispatches v1 and v2, including signed Lab in named records", () => {
  const swatches = [[7, 5000, -2500, -2500, 0], [0, 0x1200, 0x3400, 0x5600, 0]];
  const v1 = aco(1, swatches);
  const v2 = aco(2, swatches);
  const oldV1 = aco(1, [[0, 0, 0, 0, 0]]);
  const combined = new Uint8Array(oldV1.length + v2.length);
  combined.set(oldV1);
  combined.set(v2, oldV1.length);
  const colors = parseAco(v1.buffer);
  assert.deepEqual(colors, [[0, 132, 161], [18, 52, 86]]);
  assert.deepEqual(parseAco(v2.buffer), colors);
  assert.deepEqual(parseAco(combined.buffer), colors);
});

test("ASE and ACO throw format errors for truncated sections", () => {
  for (const version of [1, 2] as const) {
    const data = aco(version, [[0, 0, 0, 0, 0]]);
    for (let length = 0; length < data.length; length++) {
      assert.throws(() => parseAco(data.slice(0, length).buffer), /Photoshop swatches|ACO/i);
    }
  }
  const unknown = aco(1, []);
  unknown[1] = 3;
  assert.throws(() => parseAco(unknown.buffer), /ACO|Photoshop swatches/i);

  // The color name fits the file, but escapes its own block.
  const ase = new ArrayBuffer(40);
  const view = new DataView(ase);
  view.setUint32(0, 0x41534546);
  view.setUint32(8, 2);
  view.setUint16(12, 1);
  view.setUint32(14, 2);
  view.setUint16(18, 2);
  assert.throws(() => parseAse(ase), /ASE|Swatch Exchange/i);
  view.setUint32(14, 1000);
  assert.throws(() => parseAse(ase), /ASE|Swatch Exchange/i);
});

test("stored PNG bytes and base64 match across chunk boundaries", () => {
  const hashes = [
    [3, "cbe5ecf5076a655ef27e1ec8e74c9cca983906768c5e9c8b48182728b107fb7e"],
    [4, "e7b3dd38702ceb063654b17d78166216229d11aa4e5ac2a5fd3ce6947bed0365"],
  ] as const;
  for (const [components, digest] of hashes) {
    const width = 257, height = 145;
    const data = Uint8Array.from({ length: width * height * components }, (_, i) => (i * 37 + (i >>> 3)) & 255);
    const png = encodePng({ width, height, components, data });
    assert.equal(createHash("sha256").update(png).digest("hex"), digest);
    for (let tail = 0; tail < 3; tail++) {
      const bytes = png.subarray(3, png.length - tail);
      assert.equal(base64(bytes), Buffer.from(bytes).toString("base64"));
    }
  }
});

test("4000×3000 PNG data URL stays below a 256 MB Node old-space cap", async () => {
  const source = new URL("../src/index.ts", import.meta.url).href;
  const program = `
    import { createHash } from "node:crypto";
    import { pngDataUrl } from ${JSON.stringify(source)};
    globalThis.TextDecoder = undefined;
    const width = 4000, height = 3000, components = 4;
    const data = Uint8Array.from({ length: width * height * components }, (_, i) => (i * 37 + (i >>> 3)) & 255);
    const url = pngDataUrl({ width, height, components, data });
    const png = Buffer.from(url.slice("data:image/png;base64,".length), "base64");
    console.log(createHash("sha256").update(png).digest("hex"));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--max-old-space-size=256", "--input-type=module", "--eval", program,
  ], { timeout: 30000 });
  assert.equal(stdout.trim(), "e01c019893d6c8565ed9e76035ec29e5e853250f6eca17d2dcf0bae442efae46");
});

function seededBytes(n: number): Uint8ClampedArray {
  let state = 17;
  return Uint8ClampedArray.from({ length: n }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 24;
  });
}

test("nearest color agrees with brute force across repeated lookups and palette orders", () => {
  const bytes = seededBytes(24000);
  const palette: RGB[] = Array.from({ length: 64 }, (_, i) => [bytes[i * 3]!, bytes[i * 3 + 1]!, bytes[i * 3 + 2]!]);
  for (const colors of [palette, [...palette].reverse()]) {
    const nearest = makeNearest(colors);
    for (let i = 0; i < bytes.length; i += 3) {
      const query: RGB = [bytes[i]!, bytes[i + 1]!, bytes[i + 2]!];
      let winner = 0, minDistance = Infinity;
      for (const [k, color] of colors.entries()) {
        const distance = engine.colorDistance(query, color);
        if (distance >= minDistance) continue;
        minDistance = distance;
        winner = k;
      }
      assert.equal(nearest(...query), winner);
      assert.equal(nearest(...query), winner);
    }
  }
});

test("median denoise and extracted palettes keep their previous opaque output", () => {
  const width = 41, height = 17, components = 4;
  const data = seededBytes(width * height * components);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const { rgb } = prepare({ width, height, components, data }, { denoise: 0.6 });
  assert.equal(createHash("sha256").update(rgb).digest("hex"), "c7063dcffc6b24fca1fd580a0b5f834f09f072f8b2671a763c4c2335be6e93bb");

  const count = 100000;
  const colors = extractPalette(seededBytes(count * 3), new Uint8ClampedArray(count).fill(255), 64);
  assert.equal(createHash("sha256").update(JSON.stringify(colors)).digest("hex"), "c103b7e6d4ab5b0be7506cef203623d36e6de19764a862fa5835e4f53da50b1d");
});

test("downscaling includes the last row of a short dimension", () => {
  const width = 8, height = 3, components = 3;
  const data = new Uint8Array(width * height * components);
  data.fill(255, width * components * 2);
  const out = downscale({ width, height, components, data }, 3);
  assert.equal(out.height, 1);
  assert.deepEqual(out.data, new Uint8Array(9).fill(85));
});

test("async rendering matches synchronous bytes across every algorithm and output mode", async () => {
  const width = 97, height = 63;
  const rgbaImage: Pixels = { width, height, components: 4, data: seededBytes(width * height * 4) };
  const rgbImage: Pixels = { width, height, components: 3, data: seededBytes(width * height * 3) };
  const cases = [
    { mode: "mono", pixelSize: 1 },
    { mode: "tone", pixelSize: 2, edge: "soft", steps: 16 },
    { mode: "rgb", pixelSize: 3, edge: "rounded", rgbLevels: 8, bleed: 0.2 },
    { mode: "indexed", pixelSize: 4, edge: "crisp", palette: [[10, 11, 12], [10, 12, 12], [223, 190, 24]] },
  ] satisfies Partial<engine.RenderOptions>[];
  for (const [i, { id }] of engine.ALGORITHMS.entries()) {
    const image = i % 3 ? rgbaImage : rgbImage;
    const opts = { ...cases[i % cases.length], algorithm: id, originX: -3, denoise: 0.3, blur: 1, sharpen: 0.5 };
    const actual = await engine.renderAsync(image, opts);
    assert.deepEqual(actual, render(image, opts), id);
  }
});

test("async rendering checks cancellation before work and yields for timer-driven cancellation", async () => {
  const width = 5000, height = 350, components = 4;
  const data = seededBytes(width * height * components);
  const image = { width, height, components, data } as const;
  await assert.rejects(engine.renderAsync(image, {}, () => true), { name: "AbortError" });

  let cancelled = false;
  const timer = setTimeout(() => { cancelled = true; }, 0);
  try {
    await assert.rejects(engine.renderAsync(image, { pixelSize: 4999, edge: "rounded" }, () => cancelled), { name: "AbortError" });
    assert.equal(cancelled, true);
  } finally {
    clearTimeout(timer);
  }
});
