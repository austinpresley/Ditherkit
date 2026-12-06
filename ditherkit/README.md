# Ditherkit

The Photoshop plugin. For what it does and how to install it, see the [main README](../README.md).

## Commands

Run these from this folder, or from the repo root with `pnpm --filter ditherkit <command>`.

| Command | What it does |
| --- | --- |
| `pnpm dev` | Rebuild on change and reload the plugin in Photoshop |
| `pnpm build` | Build once into `dist/` |
| `pnpm ccx` | Package an installable `.ccx` into `ccx/` |
| `pnpm harness` | Run the panel at `http://localhost:5181/harness.html` against a fake Photoshop |
| `pnpm test` | Run the plugin tests locally |
| `pnpm typecheck` | Typecheck the plugin and the panel |
| `pnpm icons` | Regenerate the icons in `public/icons` |

## Where things are

| Path | What it does |
| --- | --- |
| `src/api/photoshop.ts` | Photoshop previews, document edits, batch operations, and palette and preset files |
| `src/shared/settings.ts` | Settings, presets and output types, shared by the plugin side and the panel |
| `src/main.tsx` | Hosts the panel's webview and forwards Photoshop events to it |
| `webview-ui/src/main-webview.tsx` | The panel UI, built from [Workbench](../packages/workbench) components |
| `webview-ui/src/harness/` | The browser harness and its fake Photoshop |
| `uxp.config.ts` | Plugin manifest: id, panel size, permissions |

The host and panel exchange plain data through the UXP WebView bridge. The panel receives PNG previews and rendering metadata. Full-size pixels stay on the host.

## Things that only work inside Photoshop

Use disposable PSDs to verify layer, mask, and color output, PNG export, batch Stop, and the document conversions in Photoshop. Include an offset transparent layer, a layer with an existing mask, and a large photo. Verify that a failed or cancelled write preserves the original and that a completed source-document edit can be undone in one step.

On macOS, look for `ditherkit-debug.log` under `~/Library/Application Support/Adobe/UXP/PluginsStorage/PHSP`. The packaged plugin ID is `com.andrei.ditherkit_ps` and the UXP Developer Tools build uses `com.andrei.ditherkit`. For a Photoshop process crash, collect the Photoshop version, the action in progress, and the matching report from `~/Library/Logs/DiagnosticReports`.
