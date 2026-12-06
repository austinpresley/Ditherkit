import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "@andreihuyoa/dither-engine";
import {
  DEFAULT_PREFS, DEFAULT_SETTINGS, checkPresetLibrary, mergeUserPresets, normalizePrefs, normalizeSettings, outputRestriction,
  parsePresetFile, renameUserPresets, toEngine, togglePaletteMute,
} from "../src/shared/settings.ts";

test("malformed settings are rebuilt from the closed schema", () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  const settings = normalizeSettings({
    algorithm: "unknown", mode: "unknown", edge: "unknown", paletteId: "unknown",
    dark: 123, light: " #AbC ", strength: Infinity, serpentine: "false",
    levels: null, customColors: ["bogus", "AbC", "#AbCdEf", 123], muted: 4,
    unrelated: "ignored",
  });
  assert.deepEqual(settings, { ...DEFAULT_SETTINGS, light: "#aabbcc", customColors: ["#aabbcc", "#abcdef"] });
});

test("legacy settings keep valid partial levels, colors, palettes and false values", () => {
  const settings = normalizeSettings({
    algorithm: "halftone-dot", angle: 30, mode: "indexed", paletteId: "custom", dpi: 300,
    customColors: ["#110000", "#ff0000"], muted: ["#F00"], serpentine: false,
    levels: { inBlack: 21, gamma: 2.4, outBlack: 255, outWhite: 0 },
  });
  assert.deepEqual(settings, {
    ...DEFAULT_SETTINGS, algorithm: "halftone-dot", angle: 30, mode: "indexed", paletteId: "custom", dpi: 300,
    customColors: ["#110000", "#ff0000"], muted: ["#ff0000"], serpentine: false,
    levels: { inBlack: 21, inWhite: 255, gamma: 2.4, outBlack: 255, outWhite: 0 },
  });
  assert.deepEqual(normalizeSettings(settings), settings);
});

test("bounds persisted render settings before handing them to the engine", () => {
  const settings = normalizeSettings({
    mode: "rgb", rgbLevels: 1e100, strength: -90, scale: 9000, angle: -1e100,
    autoColors: 100, steps: 1, blur: 25, pixelSize: -1, dpi: 1, sharpen: 500, denoise: -10,
    bleed: -1000, alphaThreshold: 500, seed: -4, levels: { inBlack: 999, inWhite: 0, gamma: 0 },
    customColors: Array.from({ length: 300 }, (_, i) => i.toString(16).padStart(6, "0")),
  });
  assert.deepEqual(settings, {
    ...DEFAULT_SETTINGS, mode: "rgb", rgbLevels: 8, strength: 0, scale: 64, angle: -360,
    autoColors: 64, steps: 2, blur: 20, pixelSize: 1, sharpen: 200, denoise: 0,
    bleed: -100, alphaThreshold: 255, seed: 0, levels: { ...DEFAULT_SETTINGS.levels, inBlack: 253, gamma: 0.1 },
    customColors: Array.from({ length: 256 }, (_, i) => "#" + i.toString(16).padStart(6, "0")),
  });
  const image = { width: 1, height: 1, components: 4, data: new Uint8Array([123, 100, 80, 255]) } as const;
  assert.equal(render(image, toEngine(settings, null, 1, { x: 0, y: 0 })).data.length, 4);
});

test("keeps the 65th custom and muted color in legacy settings and presets", () => {
  const customColors = Array.from({ length: 65 }, (_, i) => "#" + i.toString(16).padStart(6, "0"));
  const settings = { paletteId: "custom", customColors, muted: customColors };
  const prefs = normalizePrefs({ settings, presets: [{ name: "Legacy", settings }] });
  for (const entry of [prefs.settings, prefs.presets[0].settings]) {
    assert.deepEqual(entry.customColors, customColors);
    assert.deepEqual(entry.muted, customColors);
  }
});

test("stale swatches never take the mute slots of active palette colors", () => {
  const customColors = Array.from({ length: 256 }, (_, i) => "#" + i.toString(16).padStart(6, "0"));
  const stale = ["#ff0000", "#00ff00", "#ff00ff"];
  const muted = [...stale, ...customColors.slice(0, 253)];
  assert.deepEqual(togglePaletteMute(muted, customColors, customColors[253]), customColors.slice(0, 254));
  const settings = normalizeSettings({ paletteId: "custom", customColors, muted: [...stale, ...customColors] });
  assert.deepEqual(settings.muted, customColors);
  assert.deepEqual(togglePaletteMute(settings.muted, customColors, customColors[255]), customColors.slice(0, 255));
});

test("rejects huge preset counts before normalizing and bounds merged preset bytes", () => {
  const oversized = new Array(513);
  Object.defineProperty(oversized, 0, { get() { assert.fail("preset should not be normalized"); } });
  assert.throws(() => normalizePrefs({ presets: oversized }), /up to 512 user presets/);
  assert.throws(() => parsePresetFile(JSON.stringify({ presets: Array(513).fill(null) })), /up to 512 user presets/);

  const colors = Array.from({ length: 256 }, (_, i) => "#" + i.toString(16).padStart(6, "0"));
  const library = Array.from({ length: 256 }, (_, i) => ({
    name: `Palette ${i}`, settings: { ...DEFAULT_SETTINGS, customColors: colors, muted: colors },
  }));
  assert.throws(() => checkPresetLibrary(library), /limit is 1 MiB/);
});

test("recovers valid preferences and user presets from mixed saved data", () => {
  assert.throws(() => normalizePrefs(null), /preferences/i);
  const prefs = normalizePrefs({
    appearance: "unknown", checkBeforeDither: false, source: "merged", output: "replace", family: "noise",
    open: { tone: true, pattern: "yes", custom: true }, settings: { levels: { inWhite: 200 } },
    presets: [null, { name: { bad: true }, settings: {} }, { name: "Saved", builtIn: true, settings: { levels: { gamma: 2 } } }],
  });
  assert.deepEqual(prefs, {
    ...DEFAULT_PREFS, checkBeforeDither: false, source: "merged", family: "noise",
    open: { ...DEFAULT_PREFS.open, tone: true }, settings: { ...DEFAULT_SETTINGS, levels: { ...DEFAULT_SETTINGS.levels, inWhite: 200 } },
    presets: [{ name: "Saved", settings: { ...DEFAULT_SETTINGS, levels: { ...DEFAULT_SETTINGS.levels, gamma: 2 } } }],
  });
});

test("preset imports accept old partial entries, report rejected entries and reject invalid files", () => {
  assert.throws(() => parsePresetFile("{"));
  assert.throws(() => parsePresetFile('{"presets":null}'), /preset file/i);
  assert.throws(() => parsePresetFile('{"ditherkitPresets":2,"presets":[]}'), /preset file/i);
  assert.throws(() => parsePresetFile('{"presets":[{"name":"No settings"}]}'), /no valid presets/i);
  const { presets, skipped } = parsePresetFile(JSON.stringify({ presets: [
    { name: "Retro", settings: { mode: "mono" } },
    { name: "  ", settings: {} },
    { name: "Retro", builtIn: true, settings: { mode: "tone", levels: { inWhite: 180 } } },
  ] }));
  assert.equal(skipped, 1);
  assert.deepEqual(presets, [
    { name: "Retro", settings: DEFAULT_SETTINGS },
    { name: "Retro", settings: { ...DEFAULT_SETTINGS, mode: "tone", levels: { ...DEFAULT_SETTINGS.levels, inWhite: 180 } } },
  ]);
});

test("duplicate preset names survive loading and cannot be added by a rename collision", () => {
  const { presets } = normalizePrefs({ presets: [
    { name: "Same name", settings: { strength: 10 } },
    { name: "Same name", settings: { strength: 90 } },
    { name: "Other", settings: { strength: 50 } },
  ] });
  assert.deepEqual(presets.map(({ settings }) => settings.strength), [10, 90, 50]);
  assert.deepEqual(renameUserPresets(presets, ["Same name", "Same name", "Other"]), presets);
  assert.deepEqual(renameUserPresets(presets, ["Same name", "Renamed", "Other"]).map(({ name }) => name),
    ["Same name", "Renamed", "Other"]);
  assert.throws(() => renameUserPresets(presets, ["Other", "Same name", "Other"]), /already uses the name/);
  assert.throws(() => mergeUserPresets(presets, [{ name: "Same name", settings: {} }]), /more than one existing preset/i);
  assert.equal(mergeUserPresets(presets, [{ name: "Other", settings: { strength: 20 } }]).length, 3);
});

test("layer-specific and batch-only output restrictions match the available operations", () => {
  assert.ok(outputRestriction("merged", "replace"));
  assert.ok(outputRestriction("merged", "mask"));
  assert.ok(outputRestriction("layer", "png", true));
  assert.equal(outputRestriction("layer", "png"), undefined);
  assert.equal(outputRestriction("layer", "document", true), undefined);
  assert.equal(outputRestriction("merged", "document"), undefined);
});
