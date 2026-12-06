# dither-engine

The image code behind Ditherkit: dithering, halftones, palettes and a small PNG encoder. It's plain TypeScript with no Photoshop or browser dependencies, so the same code runs inside Photoshop, in the browser harness and in Node tests.

```ts
import { render, PALETTES } from "@andreihuyoa/dither-engine";

const out = render(pixels, {
  algorithm: "atkinson",
  mode: "indexed",
  palette: PALETTES.find((p) => p.id === "gameboy")!.colors,
  pixelSize: 3,
});
```

`pixels` is `{ data, width, height, components }` with 8-bit RGB or RGBA data. The data length must match `width * height * components`. The result has the same shape and keeps the source alpha at each pixel unless you set an alpha threshold. `ALGORITHMS` lists every pattern; `DEFAULTS` documents every option.

For work that should yield to the UI, call `await renderAsync(pixels, options, isCancelled)`. It produces the same bytes as `render` and rejects with `AbortError` when the optional callback returns true.

`separate(image, colors)` returns a `Uint16Array`. Each value is a zero-based color index or `NO_COLOR` (65535) for transparent pixels or an empty color list. The engine supports up to 256 indexed or extracted colors, 256 tone steps, 40 RGB levels per channel, and a blur radius up to 20 working pixels.

The steps, in order: downsample to the pixel size, then denoise, blur, sharpen and Levels, then dither, then scale back up with crisp, soft or rounded edges.

```bash
pnpm test      # node --test, using Node's built-in TypeScript support
pnpm gallery   # re-render the README images in docs/images/patterns
```
