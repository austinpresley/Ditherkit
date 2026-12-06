// Settings shared by the panel (webview) and the Photoshop side (UXP). Everything here is plain data
// so it crosses the postMessage bridge unchanged.
import {
  ALGORITHMS, DEFAULT_LEVELS, FAMILIES, PALETTES, algorithmInfo, parseHex, toHex,
  type ColorMode, type EdgeStyle, type Family, type Levels, type RenderOptions, type RGB,
} from "@andreihuyoa/dither-engine";

/** "fit" shows the whole source; a number is preview pixels per document pixel (1 = 100%). */
export type Zoom = "fit" | number;
export const ZOOM_STEPS = [0.25, 0.5, 1, 2, 4, 8];

/** What the preview stage shows: a zoom, the document point at its center, and its size in CSS pixels. */
export interface Viewport {
  zoom: Zoom;
  cx: number | null;
  cy: number | null;
  width: number;
  height: number;
}
export type Source = "layer" | "merged";
export type Output = "layer" | "replace" | "separate" | "mask" | "document" | "png";

export interface DitherSettings {
  algorithm: string;
  /** 0–100 */
  strength: number;
  serpentine: boolean;
  /** Halftone / mosaic / modulation cell, in document pixels. */
  scale: number;
  angle: number;

  mode: ColorMode;
  steps: number;
  dark: string;
  light: string;
  /** "auto", a built-in palette id, or "custom". */
  paletteId: string;
  autoColors: number;
  customColors: string[];
  muted: string[];
  rgbLevels: number;

  pixelSize: number;
  /** Interpret pixel size against this resolution: at 300 ppi a 4 px pixel prints at the same size as 1 px at 72. 0 = off. */
  dpi: number;
  blur: number;
  /** 0–200 */
  sharpen: number;
  /** 0–100 */
  denoise: number;
  levels: Levels;
  invert: boolean;

  edge: EdgeStyle;
  /** -100–100 */
  bleed: number;
  /** 0 keeps soft transparency. */
  alphaThreshold: number;
  seed: number;
}

export const DEFAULT_SETTINGS: DitherSettings = {
  algorithm: "floyd-steinberg",
  strength: 100,
  serpentine: true,
  scale: 8,
  angle: 45,
  mode: "mono",
  steps: 4,
  dark: "#000000",
  light: "#ffffff",
  paletteId: "auto",
  autoColors: 8,
  customColors: [],
  muted: [],
  rgbLevels: 2,
  pixelSize: 1,
  dpi: 0,
  blur: 0,
  sharpen: 0,
  denoise: 0,
  levels: { ...DEFAULT_LEVELS },
  invert: false,
  edge: "crisp",
  bleed: 0,
  alphaThreshold: 0,
  seed: 1,
};

export interface Preset {
  name: string;
  builtIn?: boolean;
  settings: Partial<DitherSettings>;
}

export const BUILT_IN_PRESETS: Preset[] = [
  { name: "Classic 1-bit", builtIn: true, settings: { algorithm: "atkinson", mode: "mono", pixelSize: 1 } },
  { name: "Newsprint", builtIn: true, settings: { algorithm: "halftone-dot", mode: "mono", scale: 6, angle: 45, dark: "#1b1b1b", light: "#f4f1ea" } },
  { name: "Game Boy", builtIn: true, settings: { algorithm: "bayer-4", mode: "indexed", paletteId: "gameboy", pixelSize: 3, edge: "crisp" } },
  { name: "Risograph", builtIn: true, settings: { algorithm: "blue-noise", mode: "indexed", paletteId: "riso", pixelSize: 2 } },
  { name: "Photocopy", builtIn: true, settings: { algorithm: "xerox", mode: "mono", levels: { inBlack: 30, inWhite: 210, gamma: 1, outBlack: 0, outWhite: 255 } } },
  { name: "Scanlines", builtIn: true, settings: { algorithm: "beam-h", mode: "tone", steps: 2, scale: 5, dark: "#0d1b2a", light: "#e0f2ff" } },
  { name: "Soft blobs", builtIn: true, settings: { algorithm: "bayer-8", mode: "mono", pixelSize: 6, edge: "rounded" } },
];

export interface Prefs {
  appearance: "workbench" | "photoshop";
  checkBeforeDither: boolean;
  source: Source;
  output: Output;
  family: Family;
  open: Record<string, boolean>;
  settings: DitherSettings;
  presets: Preset[];
}

export const DEFAULT_PREFS: Prefs = {
  appearance: "workbench",
  checkBeforeDither: true,
  source: "layer",
  output: "layer",
  family: "diffusion",
  open: { pattern: true, color: true, tone: false, scale: false },
  settings: DEFAULT_SETTINGS,
  presets: [],
};

export const OUTPUTS: { id: Output; label: string; detail: string }[] = [
  { id: "layer", label: "New layer", detail: "Above the source" },
  { id: "replace", label: "Replace source", detail: "Original kept hidden" },
  { id: "separate", label: "Color layers", detail: "One fill layer per color, masked" },
  { id: "mask", label: "Layer mask", detail: "On the source layer" },
  { id: "document", label: "New document", detail: "Same size and resolution" },
  { id: "png", label: "PNG file", detail: "Saved where you choose" },
];

export const PRINT_RESOLUTIONS = [0, 72, 100, 150, 200, 300] as const;
export const MAX_PALETTE_COLORS = 256;
export const MAX_AUTO_COLORS = 64;
const MAX_PRESETS = 512;
const MAX_PRESET_LIBRARY_BYTES = 1024 * 1024;
const ALGORITHM_IDS = ALGORITHMS.map(({ id }) => id);
const PALETTE_IDS = ["auto", "custom", ...PALETTES.map(({ id }) => id)];
const FAMILY_IDS = FAMILIES.map(({ id }) => id);
const OUTPUT_IDS = OUTPUTS.map(({ id }) => id);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string | number>(value: unknown, choices: readonly T[], fallback: T): T {
  return choices.find((choice) => choice === value) ?? fallback;
}

function bounded(value: unknown, min: number, max: number, fallback: number, integer = true): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, integer ? Math.round(value) : value));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function hex(value: unknown): string | undefined {
  const rgb = typeof value === "string" ? parseHex(value) : null;
  return rgb ? toHex(rgb) : undefined;
}

export function normalizePaletteColors(value: unknown): string[] {
  const colors: string[] = [];
  if (!Array.isArray(value)) return colors;
  for (const item of value) {
    const color = hex(item);
    if (color) colors.push(color);
    if (colors.length === MAX_PALETTE_COLORS) break;
  }
  return colors;
}

function normalizeMutedColors(value: unknown, palette?: readonly string[]): string[] {
  if (!Array.isArray(value)) return [];
  const allowed = palette && new Set(palette);
  const muted = new Set<string>();
  for (const item of value) {
    const color = hex(item);
    if (color && (!allowed || allowed.has(color))) muted.add(color);
    if (muted.size === MAX_PALETTE_COLORS) break;
  }
  return [...muted];
}

export function togglePaletteMute(muted: readonly string[], palette: readonly string[], color: string): string[] {
  const current = normalizeMutedColors(muted, palette);
  return current.includes(color) ? current.filter((entry) => entry !== color) : [...current, color];
}

function normalizeLevels(value: unknown): Levels {
  const levels = isRecord(value) ? value : {};
  const inBlack = bounded(levels.inBlack, 0, 253, DEFAULT_LEVELS.inBlack);
  return {
    inBlack,
    inWhite: bounded(levels.inWhite, inBlack + 2, 255, DEFAULT_LEVELS.inWhite),
    gamma: bounded(levels.gamma, 0.1, 9.99, DEFAULT_LEVELS.gamma, false),
    outBlack: bounded(levels.outBlack, 0, 255, DEFAULT_LEVELS.outBlack),
    outWhite: bounded(levels.outWhite, 0, 255, DEFAULT_LEVELS.outWhite),
  };
}

/** Repairs persisted, imported or bridged settings before the panel or render engine uses them. */
export function normalizeSettings(value: unknown): DitherSettings {
  const s = isRecord(value) ? value : {};
  const d = DEFAULT_SETTINGS;
  const customColors = normalizePaletteColors(s.customColors);
  const paletteId = oneOf(s.paletteId, PALETTE_IDS, d.paletteId);
  return {
    algorithm: oneOf(s.algorithm, ALGORITHM_IDS, d.algorithm),
    strength: bounded(s.strength, 0, 100, d.strength),
    serpentine: bool(s.serpentine, d.serpentine),
    scale: bounded(s.scale, 2, 64, d.scale),
    angle: bounded(s.angle, -360, 360, d.angle, false),
    mode: oneOf<ColorMode>(s.mode, ["mono", "tone", "indexed", "rgb"], d.mode),
    steps: bounded(s.steps, 2, 16, d.steps),
    dark: hex(s.dark) ?? d.dark,
    light: hex(s.light) ?? d.light,
    paletteId: paletteId === "custom" && !customColors.length ? d.paletteId : paletteId,
    autoColors: bounded(s.autoColors, 2, MAX_AUTO_COLORS, d.autoColors),
    customColors,
    muted: normalizeMutedColors(s.muted, paletteId === "custom" && customColors.length ? customColors : undefined),
    rgbLevels: bounded(s.rgbLevels, 2, 8, d.rgbLevels),
    pixelSize: bounded(s.pixelSize, 1, 32, d.pixelSize),
    dpi: oneOf(s.dpi, PRINT_RESOLUTIONS, 0),
    blur: bounded(s.blur, 0, 20, d.blur),
    sharpen: bounded(s.sharpen, 0, 200, d.sharpen),
    denoise: bounded(s.denoise, 0, 100, d.denoise),
    levels: normalizeLevels(s.levels),
    invert: bool(s.invert, d.invert),
    edge: oneOf<EdgeStyle>(s.edge, ["crisp", "soft", "rounded"], d.edge),
    bleed: bounded(s.bleed, -100, 100, d.bleed),
    alphaThreshold: bounded(s.alphaThreshold, 0, 255, d.alphaThreshold),
    seed: bounded(s.seed, 0, 0xffffffff, d.seed),
  };
}

export function outputRestriction(source: Source, output: Output, batch = false): string | undefined {
  if (source === "merged" && (output === "replace" || output === "mask")) return "Requires an active layer";
  if (batch && output === "png") return "Choose another output for batch";
}

function checkPresetCount(count: number): void {
  if (count > MAX_PRESETS) throw new Error(`Ditherkit supports up to ${MAX_PRESETS} user presets.`);
}

export function checkPresetLibrary(presets: readonly Preset[]): void {
  checkPresetCount(presets.length);
  if (new TextEncoder().encode(JSON.stringify(presets)).byteLength > MAX_PRESET_LIBRARY_BYTES) {
    throw new Error("Ditherkit's preset library limit is 1 MiB. Keep fewer presets and try again.");
  }
}

function normalizeUserPresets(value: unknown[]): { presets: Preset[]; skipped: number } {
  checkPresetCount(value.length);
  const presets: Preset[] = [];
  let skipped = 0;
  for (const item of value) {
    const name = isRecord(item) && typeof item.name === "string" ? item.name.trim() : "";
    if (!name || !isRecord(item) || !isRecord(item.settings)) {
      skipped++;
      continue;
    }
    presets.push({ name, settings: normalizeSettings(item.settings) });
  }
  checkPresetLibrary(presets);
  return { presets, skipped };
}

export function renameUserPresets(presets: readonly Preset[], names: readonly string[]): Preset[] {
  if (names.length !== presets.length) throw new Error("The preset list changed. Reopen Manage Presets and try again.");
  const renamed = new Set<string>();
  const kept = presets.flatMap((preset, index) => {
    if (names[index] === "") return [];
    const name = names[index].trim() || preset.name;
    if (name !== preset.name) renamed.add(name);
    return [{ ...preset, name }];
  });
  const used = new Set<string>();
  for (const { name } of kept) {
    if (renamed.has(name) && used.has(name)) throw new Error(`A preset already uses the name “${name}”. Choose another name.`);
    used.add(name);
  }
  return kept;
}

export function mergeUserPresets(current: readonly Preset[], incoming: readonly Preset[]): Preset[] {
  const names = new Set(incoming.map(({ name }) => name));
  const replaced = new Set<string>();
  const retained = current.filter(({ name }) => {
    if (!names.has(name)) return true;
    if (replaced.has(name)) throw new Error(`More than one existing preset is named “${name}”. Rename them before replacing one.`);
    replaced.add(name);
    return false;
  });
  return [...retained, ...incoming];
}

export function normalizePrefs(value: unknown): Prefs {
  if (!isRecord(value)) throw new Error("Saved preferences must be an object.");
  const open = isRecord(value.open) ? value.open : {};
  const settings = normalizeSettings(value.settings);
  const source = oneOf<Source>(value.source, ["layer", "merged"], DEFAULT_PREFS.source);
  const output = oneOf(value.output, OUTPUT_IDS, DEFAULT_PREFS.output);
  return {
    appearance: oneOf<Prefs["appearance"]>(value.appearance, ["workbench", "photoshop"], DEFAULT_PREFS.appearance),
    checkBeforeDither: bool(value.checkBeforeDither, DEFAULT_PREFS.checkBeforeDither),
    source,
    output: outputRestriction(source, output) ? DEFAULT_PREFS.output : output,
    family: oneOf(value.family, FAMILY_IDS, algorithmInfo(settings.algorithm).family),
    open: Object.fromEntries(Object.entries(DEFAULT_PREFS.open).map(([key, initial]) => [key, bool(open[key], initial)])),
    settings,
    presets: Array.isArray(value.presets) ? normalizeUserPresets(value.presets).presets : [],
  };
}

export function parsePresetFile(text: string): { presets: Preset[]; skipped: number } {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || !Array.isArray(value.presets) || (value.ditherkitPresets !== undefined && value.ditherkitPresets !== 1)) {
    throw new Error("This isn't a supported Ditherkit preset file.");
  }
  const result = normalizeUserPresets(value.presets);
  if (!result.presets.length) throw new Error("No valid presets found.");
  return result;
}

/** Colors of the selected palette before muting, as hex. Auto palettes come from the image, so they're passed in. */
export function paletteHex(s: DitherSettings, auto: string[] | null): string[] {
  if (s.paletteId === "custom") return s.customColors;
  if (s.paletteId === "auto") return auto ?? [];
  const p = PALETTES.find((x) => x.id === s.paletteId);
  return p ? p.colors.map((c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("")) : [];
}

/**
 * Engine options for an image rendered at `scale` preview pixels per document pixel.
 * `palette` is the active (unmuted) palette; `origin` aligns pattern phase with the full render.
 */
export function toEngine(s: DitherSettings, palette: RGB[] | null, scale: number, origin: { x: number; y: number }, docResolution = 72): Partial<RenderOptions> {
  const dpiFactor = s.dpi > 0 ? Math.max(1, docResolution / s.dpi) : 1;
  const docPixel = s.pixelSize * dpiFactor;
  const p = Math.max(1, Math.round(docPixel * scale));
  const family = algorithmInfo(s.algorithm).family;
  const cellDoc = family === "diffusion" || family === "ordered" || family === "noise" ? s.scale : s.scale * dpiFactor;
  return {
    algorithm: s.algorithm,
    strength: s.strength / 100,
    serpentine: s.serpentine,
    // Below ~4 preview pixels a cell aliases into moiré, so scaled-down previews keep cells at least that big.
    cell: Math.max(scale < 1 ? 4 : 2, (cellDoc * scale) / p),
    angle: s.angle,
    mode: s.mode,
    steps: s.steps,
    dark: parseHex(s.dark) ?? [0, 0, 0],
    light: parseHex(s.light) ?? [255, 255, 255],
    palette,
    rgbLevels: s.rgbLevels,
    pixelSize: p,
    blur: (s.blur * scale) / p,
    sharpen: s.sharpen / 100,
    denoise: s.denoise / 100,
    levels: s.levels,
    invert: s.invert,
    edge: s.edge,
    bleed: s.bleed / 100,
    alphaThreshold: s.alphaThreshold,
    originX: origin.x,
    originY: origin.y,
    seed: s.seed,
  };
}

/** The palette the engine should use: the selected colors minus muted ones (never fewer than two). */
export function activePalette(s: DitherSettings, all: string[]): RGB[] | null {
  if (s.mode !== "indexed") return null;
  const muted = new Set(s.muted.map((m) => m.toLowerCase()));
  let use = all.filter((h) => !muted.has(h.toLowerCase()));
  if (use.length < 2) use = all;
  const rgb = use.map((h) => parseHex(h)).filter((c): c is RGB => !!c);
  return rgb.length >= 2 ? rgb : [[0, 0, 0], [255, 255, 255]];
}

export function summarize(s: DitherSettings): Record<string, string> {
  const alg = algorithmInfo(s.algorithm);
  const mode = { mono: "Mono", tone: `Tone · ${s.steps}`, indexed: "Indexed", rgb: `RGB · ${s.rgbLevels ** 3}` }[s.mode];
  return {
    pattern: `${alg.name}${s.strength !== 100 ? ` · ${s.strength}%` : ""}`,
    color: mode,
    tone: s.levels.inBlack !== 0 || s.levels.inWhite !== 255 || s.levels.gamma !== 1 || s.levels.outBlack !== 0 || s.levels.outWhite !== 255 || s.blur || s.sharpen || s.denoise || s.invert ? "Adjusted" : "Off",
    scale: `${s.pixelSize} px${s.edge !== "crisp" && s.pixelSize > 1 ? ` · ${s.edge}` : ""}${s.dpi ? ` · ${s.dpi} ppi` : ""}`,
  };
}
