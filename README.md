# REA Photoshop plugins

Free, open source Photoshop plugins.

## Why this exists

I'm a beginner graphic designer, and I've been looking for ways to work faster and get more interesting results. Again and again, the tools that would help most turn out to be paid plugins. That's a real wall when you're starting out.

So I'm rebuilding them. When a paid plugin does something I want, I study what it does and how that kind of effect works, with help from [REA (Reverse Engineer Anything)](https://github.com/morluto/rea), then write my own version from scratch and release it here for free. The plugins are built from published techniques; no code from paid plugins is copied.

## Plugins

Click a plugin to see what it does and how to install it.

<details>
<summary><strong>Ditherkit</strong>: dithering, halftones and bitmap effects (v1.0.1)</summary>

<br>

<p>
  <img src="docs/images/panel-dark.png" width="300" alt="Ditherkit panel in Photoshop's dark theme, previewing a round-dot halftone">
  &nbsp;
  <img src="docs/images/panel-light.png" width="300" alt="Ditherkit panel in the light theme, with an 8-color palette taken from the image">
</p>

Photoshop's built-in Bitmap mode takes a dozen steps, flattens your file, and gives you a handful of patterns. Pick a pattern in Ditherkit, adjust it against the preview, and press Dither. New layer is the default output and leaves the source layer intact.

| | | | |
| :-: | :-: | :-: | :-: |
| ![Floyd–Steinberg](docs/images/patterns/floyd-steinberg.png) | ![Atkinson](docs/images/patterns/atkinson.png) | ![Bayer 8×8](docs/images/patterns/bayer-8.png) | ![Blue noise](docs/images/patterns/blue-noise.png) |
| Floyd–Steinberg | Atkinson | Bayer 8×8 | Blue noise |
| ![Round-dot halftone](docs/images/patterns/halftone-dot.png) | ![Line screen](docs/images/patterns/halftone-line.png) | ![Mosaic](docs/images/patterns/mosaic-round.png) | ![H beam](docs/images/patterns/beam-h.png) |
| Halftone, round dot | Halftone, line | Mosaic | H beam |
| ![Xerox grain](docs/images/patterns/xerox.png) | ![Four-step tone ramp](docs/images/patterns/tone-ramp.png) | ![PICO-8 palette](docs/images/patterns/indexed-pico8.png) | ![Rounded edges](docs/images/patterns/rounded.png) |
| Xerox grain | Four-step tone ramp | PICO-8 palette | Rounded edges |

#### What it can do

- **31 patterns** in six groups: error diffusion (Floyd–Steinberg, Atkinson, Jarvis, Stucki, Sierra and others), ordered (Bayer, clustered), halftone (dot, ellipse, diamond, line, crosshatch at any angle), mosaic, noise (blue noise, Xerox grain) and modulation (scan lines that bend with brightness). Each one has a thumbnail rendered from your own image.
- **Color modes:**
  - Mono, and tone ramps between any two colors (including your foreground and background colors).
  - Indexed palettes: built-in ones, colors pulled from the image, or your own. Import Adobe `.ase` / `.aco` and GIMP `.gpl` files, and export `.gpl`.
  - RGB with a set number of levels per channel.
- **Tone controls:** a Levels control with five handles over the image's histogram, plus blur, sharpen, denoise and invert.
- **Scale and edges:** chunky pixels, print-resolution sizing, and crisp, soft or rounded edges.
- **Preview:** zoom from Fit up to 800%, pan around, and drag a line across to compare with the original.
- **Output:** a new layer, a replacement for the source (the original stays, hidden), one masked fill layer per color, a layer mask, a new document, or a PNG.
- **Batch:** dither every selected layer with the same settings.
- **Document check:** warns about CMYK, 16-bit or non-sRGB documents and converts them in one click.
- **Presets** you can save, rename, delete, import and export.
- **Two themes:** the panel's own look, light or dark to match Photoshop, or Photoshop's native look.

#### Install

The fork requires Photoshop 26.11 or newer. Adobe fixed a crash when WebView panels change visibility in that version. [Adobe Photoshop changelog](https://developer.adobe.com/photoshop/uxp/ps_reference/changelog/#photoshop-2611-september-2025)

1. Get the fork's 1.0.1 CCX or make it using the [build instructions](#building-from-source).
2. Double-click it. Creative Cloud asks you to confirm installing a third-party plugin; accept.
3. Restart Photoshop if it was open. The panel is under *Plugins › Ditherkit*.

If Creative Cloud won't install it, load it with UXP Developer Tools instead (see [Building from source](#building-from-source)).

#### Using it

1. Select a layer, or switch the source to **Visible** to use everything you can see.
2. Pick a pattern and color mode. The preview at the top updates as you go. Drag the line across it to compare with the original. Scroll over the preview to zoom, drag to move around, and click a spot to see it at 100%.
3. Choose what the result should become with the arrow on the **Dither** button. The button shows your choice.
4. Press **Dither**. Layer, mask, and color-layer changes in the source document are grouped into one undo step. New document opens a separate document and PNG export writes a file.

Ditherkit works on RGB documents at 8 bits per channel. The document check can convert the current document in place. Diffusion previews approximate the final pattern because rendering a crop starts diffusion at the edge of that crop.

Full-size Dither runs have a 32-megapixel source ceiling. Some settings reach the 512 MiB working memory budget earlier. Layer Mask preserves an existing pixel mask by declining the operation, and Stop rolls back the active batch.

See the [changelog](ditherkit/CHANGELOG.md) for what changed in each version.

</details>

## Installing plugins

Creative Cloud installs Photoshop plugins from `.ccx` files. The original Ditherkit 1.0.0 package is available from [upstream Releases](https://github.com/andreihuyoa/rea-photoshop-plugins/releases/tag/ditherkit-v1.0.0). To remove a plugin, open Creative Cloud and go to *Stock & Marketplace › Plugins › Manage plugins*.

## Building from source

You need Node.js 22.18 or newer and pnpm. Install Adobe UXP Developer Tools from Creative Cloud if you want to load the build directly into Photoshop. [pnpm](https://pnpm.io)

```bash
git clone https://github.com/austinpresley/rea-photoshop-plugins.git
cd rea-photoshop-plugins
pnpm install --frozen-lockfile
pnpm build
```

Then load a plugin:

1. In Photoshop, go to *Settings › Plugins*, turn on **Enable Developer Mode**, and restart Photoshop.
2. In UXP Developer Tools, click **Add Plugin** and choose the plugin's `dist/manifest.json` (for Ditherkit, `ditherkit/dist/manifest.json`).
3. Click **Load**.

To make your own `.ccx`, run `pnpm --filter ditherkit ccx`. The file appears in `ditherkit/ccx/`.

## What's in the repo

| Folder | What it is |
| --- | --- |
| [`ditherkit`](ditherkit) | The Ditherkit plugin, built with [Bolt UXP](https://github.com/hyperbrew/bolt-uxp), React and a webview UI |
| [`packages/workbench`](packages/workbench) | The design system every plugin here uses: themes, React components and layout rules |
| [`packages/dither-engine`](packages/dither-engine) | The dithering, palette and image code. Plain TypeScript with no Photoshop dependencies, so it runs and is tested in Node |

## Development

```bash
pnpm dev        # rebuild on change and reload the plugin in Photoshop
pnpm harness    # open http://localhost:5181/harness.html to use the panel with a fake Photoshop
pnpm test       # engine and plugin tests
pnpm typecheck  # all packages
```

When using `pnpm dev`, load the plugin in UXP Developer Tools with **Load**, not **Load & Watch**; Bolt UXP handles reloading itself.

## Credits

- [REA (Reverse Engineer Anything)](https://github.com/morluto/rea) for helping me understand how the features I wanted work.
- [Bolt UXP](https://github.com/hyperbrew/bolt-uxp) by Hyper Brew for the plugin build setup.
- [IBM Plex](https://github.com/IBM/plex), used under the SIL Open Font License.
- Ditherkit's algorithms come from published work: Floyd and Steinberg (1976), Jarvis, Judice and Ninke (1976), Stucki (1981), Bill Atkinson's dithering for the original Macintosh, Frankie Sierra's filters, Shiau and Fan (1996), and Ulichney's void-and-cluster method (1993) for blue noise.

## License

[MIT](LICENSE)
