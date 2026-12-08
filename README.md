# Ditherkit

Ditherkit is a free, open-source Photoshop plugin for dithering, halftones, and bitmap effects.

<img src="docs/images/panel-dark.png" width="300" alt="Ditherkit in Photoshop previewing a round-dot halftone">

Choose from 31 patterns, adjust colors and tones, and compare the result with the original in a live preview. Apply the effect to a new layer or a layer mask, or export it as a PNG.

## Install

Ditherkit requires Photoshop 26.11 or later. Double-click the `.ccx` file to install it with Creative Cloud, then open **Plugins → Ditherkit** in Photoshop.

## Build from source

With Node.js 22.18 or later and pnpm, run these commands from the repo root.

```bash
pnpm install --frozen-lockfile
pnpm --filter ditherkit ccx
```

Find the installer in `ditherkit/ccx/`. For development commands, see the [plugin README](ditherkit/README.md).

## License

Andrei Huyo-a created Ditherkit as part of [rea-photoshop-plugins](https://github.com/andreihuyoa/rea-photoshop-plugins). Ditherkit is available under the [MIT license](LICENSE).
