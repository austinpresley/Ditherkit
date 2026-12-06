// Panel-facing Photoshop API. Only plain data and bounded preview URLs cross the bridge.
import {
  ALGORITHMS, DEFAULTS, algorithmInfo, autoPalette, extractPalette, histogram, outputColors, parseHex,
  parsePaletteFile, pngDataUrl, prepare, render, renderAsync, toGpl, toHex,
  type Pixels, type RenderOptions, type RGB,
} from "@andreihuyoa/dither-engine";
import { photoshop, uxp } from "../globals";
import { activePalette, MAX_AUTO_COLORS, MAX_PALETTE_COLORS, normalizeSettings, paletteHex, toEngine, type DitherSettings, type Output, type Source, type Viewport } from "../shared/settings";
import {
  activeDoc, Cancelled, checkCancel, historyId, layerList, mutate, OwnedDocuments, previewJob, readModal,
  report, requireDocument, selectedIds, StageLog, validateRgb8, withHistory, writeModal,
  type Document, type Layer,
} from "./photoshop-host";
import {
  alignToPixelGrid, area, equalBounds, height, integerBounds, intersect,
  PREVIEW_MAX, PREVIEW_URL_BUDGET, preflightFull, previewRoi, readPixels, sample, sampleScale, scaledSize, validBounds, width,
  type Bounds, type PixelRead, type PixelTarget, type Size,
} from "./photoshop-imaging";
import { ensureNoUserMask, restoreDocument, validateOutput, writeDocument, writeLayerOutput } from "./photoshop-output";

const { app, action, constants } = photoshop;
type Listener = (event: string) => void;
type ProgressListener = (done: number, total: number) => void;
type CheckCancel = () => void;

interface SourceTarget extends PixelTarget {
  bounds: Bounds;
  canvas: Bounds;
  resolution: number;
  profileName: string;
}
interface SourceState {
  target: SourceTarget;
  revision: number;
  selection: string;
  fit: Pixels;
  fullFit: PixelRead | null;
  fitScale: number;
  autoKey?: string;
  auto: string[] | null;
  roi?: { key: string; pixels: Pixels };
  before?: { key: string; url: string };
}

let src: SourceState | null = null;
let visible = true;
let sourceVersion = 0;
let previewVersion = 0;
let changeListener: Listener | null = null;
let progressListener: ProgressListener | null = null;
let batch: { stopped: boolean } | null = null;
let loading: { key: string; promise: Promise<SourceInfo> } | null = null;

export const setListeners = (onChange: Listener | null, onProgress: ProgressListener | null): void => {
  changeListener = onChange;
  progressListener = onProgress;
};

function invalidate(): void {
  src = null;
  loading = null;
  sourceVersion++;
  previewVersion++;
}

function changed(event: string): void {
  invalidate();
  if (visible) changeListener?.(event);
}

export function setPanelVisible(panelVisible: boolean): void {
  if (visible === panelVisible) return;
  visible = panelVisible;
  if (!visible) invalidate();
}

let notifications: { listener: Listener; ready: Promise<void> } | null = null;
const EVENTS = ["select", "make", "delete", "set", "open", "close", "convertMode", "imageSize", "canvasSize", "historyStateChanged"];
function ensureNotifications(): void {
  if (notifications) return;
  const listener: Listener = (event) => {
    if (notifications?.listener === listener) changed(event);
  };
  const subscription = { listener, ready: action.addNotificationListener(EVENTS, listener) };
  notifications = subscription;
  void subscription.ready.catch(() => {
    if (notifications === subscription) notifications = null;
  });
}

export function disposeNotifications(): void {
  const subscription = notifications;
  notifications = null;
  if (subscription) {
    void subscription.ready.then(() => action.removeNotificationListener(EVENTS, subscription.listener)).catch(() => {});
  }
}

function canvasOf(doc: Document): Bounds {
  return integerBounds({ left: 0, top: 0, right: doc.width, bottom: doc.height }, doc.title);
}

function targetOf(doc: Document, layer: Layer | null): SourceTarget {
  const canvas = canvasOf(doc);
  const name = layer?.name ?? "Visible";
  const resolution = doc.resolution;
  return {
    docId: doc.id, layerId: layer?.id ?? null, historyId: historyId(doc), name, canvas,
    bounds: layer ? integerBounds(layer.boundsNoEffects ?? layer.bounds, name) : canvas,
    resolution: Number.isFinite(resolution) && resolution > 0 && resolution <= 10_000 ? resolution : 72,
    profileName: doc.colorProfileName ?? "",
  };
}

function selectedLayer(doc: Document): Layer {
  const layer = doc.activeLayers[0];
  if (!layer) throw new Error("Select a layer, or set Source to Visible.");
  if (layer.kind === constants.LayerKind.GROUP) throw new Error("Pick a layer inside the group, or set Source to Visible.");
  return layer;
}

function sourceChanged(): Error {
  return new Error("The source changed. Refresh the preview and try again.");
}

function verifyTarget(expected: SourceTarget, layer: Layer | null, expectedHistory = expected.historyId): void {
  const doc = requireDocument(expected.docId);
  validateRgb8(doc);
  if ((layer?.id ?? null) !== expected.layerId || historyId(doc) !== expectedHistory) throw sourceChanged();
  const now = targetOf(doc, layer);
  if (now.resolution !== expected.resolution || now.profileName !== expected.profileName
      || !equalBounds(now.canvas, expected.canvas) || !equalBounds(now.bounds, expected.bounds)) throw sourceChanged();
}

function verifySource(target: SourceTarget): Document {
  const doc = requireDocument(target.docId);
  verifyTarget(target, target.layerId === null ? null : doc.activeLayers[0] ?? null);
  return doc;
}

function matchingSource(revision: number | undefined): SourceState | null {
  return src && (revision === undefined || revision === src.revision) ? src : null;
}

function resolvedPalette(s: DitherSettings, source: Pick<SourceState, "fit" | "auto" | "autoKey">): { all: string[]; active: RGB[] | null } {
  if (s.mode === "indexed" && s.paletteId === "auto") {
    const key = JSON.stringify([s.autoColors, s.levels, s.invert]);
    if (source.autoKey !== key || !source.auto) {
      source.auto = autoPalette(source.fit, { levels: s.levels, invert: s.invert }, s.autoColors).map(toHex);
      source.autoKey = key;
    }
  }
  const all = paletteHex(s, source.auto);
  return { all, active: activePalette(s, all) };
}

function docPixel(s: DitherSettings, target: SourceTarget): number {
  const factor = s.dpi > 0 ? Math.max(1, target.resolution / s.dpi) : 1;
  return Math.max(1, Math.round(s.pixelSize * factor));
}

function optionsAt(s: DitherSettings, active: RGB[] | null, target: SourceTarget, bounds: Bounds, scale: number): Partial<RenderOptions> {
  const pixel = docPixel(s, target);
  // Full-size pixel blocks start at the source bounds, even for an offset layer or clipped read.
  const origin = {
    x: Math.round(target.bounds.left / pixel) + Math.round((bounds.left - target.bounds.left) / pixel),
    y: Math.round(target.bounds.top / pixel) + Math.round((bounds.top - target.bounds.top) / pixel),
  };
  return toEngine(s, active, scale, origin, target.resolution);
}

export interface Check { id: "doc" | "layer" | "mode" | "bits" | "profile"; label: string; ok: boolean; fixable: boolean }
export interface Status {
  hasDoc: boolean;
  documentId?: number;
  docName: string;
  layerName: string;
  selectedCount: number;
  summary: string;
  checks: Check[];
  ready: boolean;
}

export const getStatus = async (source: Source): Promise<Status> => {
  ensureNotifications();
  const doc = activeDoc();
  if (!doc) return { hasDoc: false, docName: "", layerName: "", selectedCount: 0, summary: "No document open", checks: [], ready: false };
  const layers = doc.activeLayers;
  const layer = layers[0];
  const mode = doc.mode === constants.DocumentMode.RGB;
  const bits = doc.bitsPerChannel === constants.BitsPerChannelType.EIGHT;
  const profile = String(doc.colorProfileName ?? "");
  const srgb = !profile || /srgb/i.test(profile);
  const isGroup = layer && layer.kind === constants.LayerKind.GROUP;
  const layerOk = source === "merged" || (!!layer && !isGroup);
  const checks: Check[] = [
    { id: "layer", label: source === "merged" ? "Using all visible layers" : layer ? (isGroup ? `“${layer.name}” is a group` : `Layer “${layer.name}”`) : "No layer selected", ok: layerOk, fixable: false },
    { id: "mode", label: mode ? "RGB color" : `${String(doc.mode).replace("ColorMode", "")} color`, ok: mode, fixable: !mode },
    { id: "bits", label: bits ? "8 bits per channel" : `${String(doc.bitsPerChannel).replace("bitDepth", "")}-bit`, ok: bits, fixable: !bits },
    { id: "profile", label: srgb ? "sRGB profile" : `Profile: ${profile}`, ok: srgb, fixable: !srgb },
  ];
  const summary = [mode ? "RGB" : "Not RGB", bits ? "8-bit" : "Not 8-bit", srgb ? "sRGB" : profile.slice(0, 18)].join(" · ");
  return { hasDoc: true, documentId: doc.id, docName: doc.title, layerName: source === "merged" ? "Visible" : layer?.name ?? "", selectedCount: layers.length, summary, checks, ready: layerOk && mode && bits };
};

export const fixIssue = async (id: Check["id"], documentId?: number): Promise<void> => mutate(async () => {
  if (id !== "mode" && id !== "bits" && id !== "profile") throw new Error("Choose a fixable document check.");
  const original = requireDocument(documentId);
  const history = historyId(original);
  let edited = false;
  try {
    await writeModal("Ditherkit document fix", async (ctx) => {
      const doc = requireDocument(original.id);
      if (historyId(doc) !== history) throw sourceChanged();
      const check = () => { checkCancel(ctx); requireDocument(doc.id); };
      await withHistory(ctx, doc.id, "Ditherkit document fix", check, async () => {
        if (historyId(doc) !== history) throw sourceChanged();
        edited = true;
        if (id === "mode") await doc.changeMode(constants.ChangeMode.RGB);
        if (id === "bits") doc.bitsPerChannel = constants.BitsPerChannelType.EIGHT;
        if (id === "profile") await doc.convertProfile("sRGB IEC61966-2.1", constants.Intent.RELATIVECOLORIMETRIC, true, false);
      });
    });
  } finally {
    if (edited) changed("historyStateChanged");
  }
});

export interface SourceInfo { name: string; width: number; height: number; fitScale: number; histogram: number[]; revision: number }

function newState(target: SourceTarget, revision: number, read: PixelRead, size: Size): Omit<SourceState, "selection"> {
  const fit = sample(read, target.bounds, size);
  const fullFit = size.width === width(target.bounds) && size.height === height(target.bounds) ? read : null;
  return { target, revision, fit, fullFit, fitScale: sampleScale(fit, target.bounds), auto: null };
}

export const loadSource = async (source: Source, documentId?: number): Promise<SourceInfo> => {
  if (source !== "layer" && source !== "merged") throw new Error("Choose Layer or Visible as the source.");
  if (!visible) throw new Error("Ditherkit’s panel is hidden.");
  ensureNotifications();
  const doc = requireDocument(documentId);
  validateRgb8(doc);
  const target = targetOf(doc, source === "layer" ? selectedLayer(doc) : null);
  const selection = selectedIds(doc).join(",");
  const key = JSON.stringify([target, selection]);
  if (loading?.key === key) return loading.promise;
  invalidate();
  const revision = sourceVersion;
  const current = () => {
    if (!visible || revision !== sourceVersion) throw new Error("The preview request was superseded.");
    if (selectedIds(verifySource(target)).join(",") !== selection) throw sourceChanged();
  };
  const promise = previewJob("source", async () => {
    current();
    const size = scaledSize(target.bounds, PREVIEW_MAX);
    const read = await readModal(async (ctx) => {
      const check = () => { checkCancel(ctx); current(); };
      return readPixels(target, target.bounds, size, check);
    });
    current();
    src = { ...newState(target, revision, read, size), selection };
    return { name: target.name, width: width(target.bounds), height: height(target.bounds), fitScale: src.fitScale, histogram: histogram(src.fit), revision };
  }, () => { throw new Error("The preview request was superseded."); });
  loading = { key, promise };
  try {
    return await promise;
  } finally {
    if (loading?.promise === promise) loading = null;
  }
};

export interface PreviewResult {
  url: string;
  width: number;
  height: number;
  palette: string[];
  ms: number;
  beforeUrl: string | null;
  /** Represented rectangle in document pixels. Scale is sampled pixels per document pixel. */
  view: { x: number; y: number; w: number; h: number; scale: number };
}

export const renderPreview = async (settings: DitherSettings, vp: Viewport, revision?: number): Promise<PreviewResult | null> => {
  const source = matchingSource(revision);
  if (!source || !visible) return null;
  const version = ++previewVersion;
  return previewJob("preview", async () => {
    const current = () => visible && src === source;
    if (!current()) return null;
    const t = Date.now();
    const s = normalizeSettings(settings);
    const { target } = source;
    verifySource(target);
    const fit = vp?.zoom === "fit";
    const { read, view } = fit ? { read: target.bounds, view: target.bounds } : previewRoi(target.bounds, vp, docPixel(s, target));
    const size = scaledSize(read, PREVIEW_MAX);
    const key = JSON.stringify(read);
    let input = source.fit;
    if (!fit && !equalBounds(read, target.bounds)) {
      if (source.roi?.key !== key) {
        const raw = source.fullFit ?? await readModal(async (ctx) => {
          const check = () => {
            checkCancel(ctx);
            if (!current()) throw sourceChanged();
            verifySource(target);
          };
          return readPixels(target, read, size, check, true);
        }).catch((error: unknown) => {
          if (!current()) return null;
          throw error;
        });
        if (!raw || !current()) return null;
        source.roi = { key, pixels: sample(raw, read, size) };
      }
      input = source.roi.pixels;
    }
    if (!current() || version !== previewVersion) return null;
    const { all, active } = resolvedPalette(s, source);
    const scale = sampleScale(input, read);
    const rendered = render(input, optionsAt(s, active, target, read, scale));
    const viewSize = {
      width: Math.max(1, Math.round(width(view) * input.width / width(read))),
      height: Math.max(1, Math.round(height(view) * input.height / height(read))),
    };
    const out = sample({ image: rendered, bounds: read, profile: "" }, view, viewSize);
    const beforeKey = fit ? "fit" : JSON.stringify([read, view]);
    if (source.before?.key !== beforeKey) {
      source.before = { key: beforeKey, url: pngDataUrl(sample({ image: input, bounds: read, profile: "" }, view, viewSize)) };
    }
    const url = pngDataUrl(out);
    if (url.length + source.before.url.length > PREVIEW_URL_BUDGET) throw new Error("The preview exceeds the panel image budget.");
    return {
      url, width: out.width, height: out.height, palette: all, ms: Date.now() - t, beforeUrl: source.before.url,
      view: { x: view.left, y: view.top, w: width(view), h: height(view), scale: sampleScale(out, view) },
    };
  }, () => null);
};

export const resetPreviewCache = async (): Promise<void> => { if (src) src.before = undefined; };

const TILE_IDS = new Set(ALGORITHMS.map((algorithm) => algorithm.id));
const TILE_URL_BUDGET = 640 * 1024;
export const renderTiles = async (settings: DitherSettings, ids: string[], revision?: number): Promise<{ id: string; url: string }[]> => {
  const source = matchingSource(revision);
  if (!source || !visible || !Array.isArray(ids)) return [];
  return previewJob("tiles", async () => {
    if (!visible || src !== source) return [];
    verifySource(source.target);
    const s = normalizeSettings(settings);
    const { active } = resolvedPalette(s, source);
    const fit = source.fit;
    const bounds = { left: 0, top: 0, right: fit.width, bottom: fit.height };
    const size = scaledSize(bounds, 120);
    const sampled = sample({ image: fit, bounds, profile: "" }, bounds, size);
    const w = Math.min(72, size.width), h = Math.min(48, size.height);
    const left = Math.floor((size.width - w) / 2), top = Math.floor((size.height - h) / 2);
    const tile = sample({ image: sampled, bounds: { left: 0, top: 0, right: size.width, bottom: size.height }, profile: "" },
      { left, top, right: left + w, bottom: top + h }, { width: w, height: h });
    const result: { id: string; url: string }[] = [];
    let bytes = 0;
    for (const id of new Set(ids.slice(0, TILE_IDS.size))) {
      if (!TILE_IDS.has(id)) continue;
      const options = toEngine({ ...s, algorithm: id, pixelSize: Math.min(s.pixelSize, 2) }, active, Math.max(source.fitScale, 0.25), { x: 0, y: 0 }, source.target.resolution);
      const url = pngDataUrl(render(tile, options));
      bytes += url.length;
      if (bytes > TILE_URL_BUDGET) break;
      result.push({ id, url });
    }
    return result;
  }, () => []);
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
function preflight(settings: DitherSettings, target: SourceTarget): void {
  preflightFull(target.bounds, docPixel(settings, target), settings.mode === "rgb",
    settings.denoise > 0 || settings.sharpen > 0, settings.edge === "rounded");
}

async function fullRender(
  s: DitherSettings, target: SourceTarget, cached: SourceState | null, output: Output, log: StageLog,
  check: CheckCancel, isCancelled: () => boolean, stage: (fraction: number, label: string) => void,
): Promise<{ result: PixelRead; colors: RGB[] }> {
  stage(0.05, "Reading source pixels");
  await log.stage(`read document=${target.docId} layer=${target.layerId ?? "visible"} ${width(target.bounds)}x${height(target.bounds)} history=${target.historyId ?? "current"}`);
  const read = cached?.fullFit ?? await readPixels(target, target.bounds, undefined, check);
  check();
  const sampleSize = scaledSize(target.bounds, PREVIEW_MAX);
  const auto = s.mode === "indexed" && s.paletteId === "auto";
  const { active } = cached ? resolvedPalette(s, cached) : auto
    ? resolvedPalette(s, newState(target, 0, read, sampleSize))
    : { active: activePalette(s, paletteHex(s, null)) };
  const bounds = alignToPixelGrid(read.bounds, target.bounds, docPixel(s, target));
  stage(0.35, "Rendering dither");
  await log.stage(`compute algorithm=${s.algorithm} mode=${s.mode} ${width(bounds)}x${height(bounds)}`);
  check();
  const input = sample(read, bounds, { width: width(bounds), height: height(bounds) });
  const options = optionsAt(s, active, target, bounds, 1);
  const image = await renderAsync(input, options, isCancelled).catch((error: unknown) => {
    check();
    throw error;
  });
  await tick();
  check();
  const colors = output === "separate" ? outputColors({ ...DEFAULTS, ...options }) : [];
  stage(0.8, "Writing output");
  await log.stage(`write output=${output} document=${target.docId} ${image.width}x${image.height}`);
  check();
  return { result: { image, bounds, profile: read.profile }, colors };
}

const resultName = (s: DitherSettings) => `Dither · ${algorithmInfo(s.algorithm).name}`;

export const applyDither = async (
  settings: DitherSettings, output: Output, revision?: number,
): Promise<{ message: string; ms: number }> => mutate(async () => {
  const source = matchingSource(revision);
  if (!source) throw sourceChanged();
  const { target } = source;
  verifySource(target);
  validateOutput(output, target.layerId === null ? "merged" : "layer");
  const s = normalizeSettings(settings);
  preflight(s, target);
  const start = Date.now();
  const log = new StageLog();
  const file = output === "png"
    ? await uxp.storage.localFileSystem.getFileForSaving(`${target.name.replace(/[^\w-]+/g, "-")}-dither.png`, { types: ["png"] })
    : null;
  if (output === "png" && !file) return { message: "Export cancelled.", ms: 0 };
  let edited = false;
  try {
    const message = await writeModal("Ditherkit", async (ctx) => {
      const document = verifySource(target);
      const layer = target.layerId === null ? null : document.activeLayers[0];
      const check = () => { checkCancel(ctx); requireDocument(target.docId); };
      const verify = () => { check(); if (src !== source) throw sourceChanged(); verifySource(target); };
      verify();
      if (output === "mask" && layer) await ensureNoUserMask(document, layer);
      const { result, colors } = await fullRender(s, target, source, output, log, verify, () => ctx.isCancelled,
        (fraction, label) => report(ctx, fraction, label));
      if (output === "mask" || output === "separate") {
        if (!validBounds(intersect(target.canvas, result.bounds))) throw new Error("The source has no pixels inside the document canvas for this output.");
      }
      const name = resultName(s);
      if (output === "document" || output === "png") {
        const owner = new OwnedDocuments(ctx);
        try {
          verify();
          edited = true;
          const created = await writeDocument(owner, file ? "Ditherkit export" : name, result, target.bounds, target.resolution, () => checkCancel(ctx));
          if (file) {
            requireDocument(created.id);
            checkCancel(ctx);
            await created.saveAs.png(file, undefined, true);
            await owner.close(created);
            restoreDocument(document);
            return `Saved ${file.name}.`;
          }
          await owner.keep(() => checkCancel(ctx));
          return `Opened “${name}” as a new document.`;
        } catch (error) {
          await owner.cleanup();
          if (!ctx.isCancelled) restoreDocument(document);
          throw error;
        }
      }
      return withHistory(ctx, document.id, "Ditherkit", check, async () => {
        verify();
        edited = true;
        return writeLayerOutput(document, layer, name, result, output, colors, target.canvas, { pixels: 0, layers: 0 }, check);
      });
    });
    await log.stage("apply committed");
    return { message, ms: Date.now() - start };
  } catch (error) {
    await log.stage(`apply failed: ${String(error)}`);
    throw error;
  } finally {
    if (edited) changed("historyStateChanged");
  }
});

export const stopBatch = async (): Promise<void> => { if (batch) batch.stopped = true; };

const BATCH_PIXELS = 96_000_000;
const BATCH_LAYERS = 128;
export const ditherSelected = async (settings: DitherSettings, output: Output, revision?: number): Promise<string> => mutate(async () => {
  validateOutput(output, "layer", true);
  const source = matchingSource(revision);
  if (revision !== undefined && !source) throw sourceChanged();
  if (revision !== undefined && source?.target.layerId === null) throw new Error("Choose Layer as the source to dither selected layers.");
  const s = normalizeSettings(settings);
  const original = requireDocument();
  if (revision !== undefined && source) verifySource(source.target);
  validateRgb8(original);
  const selection = selectedIds(original).join(",");
  if (revision !== undefined && source?.selection !== selection) throw sourceChanged();
  const layers = Array.from(original.activeLayers).filter((layer) => layer.kind !== constants.LayerKind.GROUP);
  if (!layers.length) throw new Error("Select one or more layers to batch.");
  if (layers.length > BATCH_LAYERS) throw new Error("Choose no more than 128 layers per batch.");
  const targets = layers.map((layer) => targetOf(original, layer));
  for (const target of targets) preflight(s, target);
  if (targets.reduce((sum, target) => sum + area(target.bounds), 0) > BATCH_PIXELS) {
    throw new Error("The selected layers exceed Ditherkit’s batch pixel budget. Select fewer layers and try again.");
  }

  const task = { stopped: false };
  batch = task;
  const log = new StageLog();
  let edited = false;
  let done = 0;
  let outputDocuments: OwnedDocuments | undefined;
  const total = layers.length;
  const emitProgress = () => progressListener?.(done, total);
  try {
    await writeModal("Ditherkit batch", async (ctx) => {
      const doc = requireDocument(original.id);
      validateRgb8(doc);
      if (revision !== undefined && source) {
        if (src !== source) throw sourceChanged();
        verifySource(source.target);
      }
      const startingLayers = layerList(doc);
      let expectSelection = selection;
      let expectHistory = targets[0].historyId;
      const check = () => { checkCancel(ctx, task.stopped); requireDocument(doc.id); };
      const verify = (target: SourceTarget, layer: Layer) => {
        check();
        if (selectedIds(doc).join(",") !== expectSelection) throw sourceChanged();
        verifyTarget(target, layer, expectHistory);
      };
      const owner = new OwnedDocuments(ctx);
      if (output === "document") outputDocuments = owner;
      const budget = { pixels: 0, layers: 0 };
      for (const target of targets) {
        const layer = startingLayers.get(target.layerId!);
        if (!layer) throw sourceChanged();
        verify(target, layer);
        if (output === "mask") await ensureNoUserMask(doc, layer);
      }
      const run = async () => {
        emitProgress();
        const name = resultName(s);
        for (const target of targets) {
          const layer = startingLayers.get(target.layerId!)!;
          verify(target, layer);
          const cached = source?.target.docId === target.docId && source.target.layerId === target.layerId
            && source.target.historyId === expectHistory && equalBounds(source.target.bounds, target.bounds) ? source : null;
          const { result, colors } = await fullRender(s, { ...target, historyId: expectHistory }, cached, output, log,
            () => verify(target, layer), () => ctx.isCancelled || task.stopped,
            (fraction, label) => report(ctx, (done + fraction) / total, label));
          edited = true;
          if (output === "document") {
            await writeDocument(owner, name, result, target.bounds, target.resolution, () => checkCancel(ctx, task.stopped));
            restoreDocument(doc);
          } else {
            await writeLayerOutput(doc, layer, name, result, output, colors, target.canvas, budget, check);
          }
          check();
          expectSelection = selectedIds(doc).join(",");
          expectHistory = historyId(doc);
          done++;
          emitProgress();
          report(ctx, done / total, "Dithering selected layers");
        }
      };
      if (output === "document") {
        try {
          await run();
          await owner.keep(check);
        } catch (error) {
          await owner.cleanup();
          if (!ctx.isCancelled) restoreDocument(doc);
          throw error;
        }
      } else {
        await withHistory(ctx, doc.id, "Ditherkit batch", check, run);
      }
    });
    await log.stage(`batch committed layers=${done}`);
    return `Dithered ${done} layer${done === 1 ? "" : "s"}.`;
  } catch (error) {
    await log.stage(`batch interrupted after ${done}/${total}: ${String(error)}`);
    outputDocuments?.checkClosed(error);
    if (task.stopped && error instanceof Cancelled) return "Batch cancelled. Changes were rolled back.";
    throw error;
  } finally {
    batch = null;
    if (edited) changed("historyStateChanged");
  }
});

type ImportFile = NonNullable<Awaited<ReturnType<typeof uxp.storage.localFileSystem.getFileForSaving>>>;
const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

async function checkImportSize(file: ImportFile): Promise<void> {
  const { size } = await file.getMetadata();
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("Ditherkit couldn't determine the import file size.");
  if (size > MAX_IMPORT_BYTES) throw new Error("Choose a palette or preset file no larger than 4 MiB.");
}

export const importPaletteFile = async (): Promise<string[]> => {
  const file = await uxp.storage.localFileSystem.getFileForOpening({ types: ["ase", "aco", "gpl", "txt"] });
  if (!file) return [];
  await checkImportSize(file);
  const fmt = /\.(gpl|txt)$/i.test(file.name) ? uxp.storage.formats.utf8 : uxp.storage.formats.binary;
  const data = await file.read({ format: fmt });
  const colors = parsePaletteFile(file.name, data as ArrayBuffer | string);
  if (!colors.length) throw new Error(`No colors found in ${file.name}.`);
  return colors.slice(0, MAX_PALETTE_COLORS).map(toHex);
};

/** Reads a bounded RGB snapshot and closes only a document opened by this call. */
export const importPaletteFromImage = async (count: number): Promise<string[]> => mutate(async () => {
  const n = Number.isFinite(count) ? Math.max(1, Math.min(MAX_AUTO_COLORS, Math.round(count))) : 8;
  const file = await uxp.storage.localFileSystem.getFileForOpening({ types: ["png", "jpg", "jpeg", "gif", "webp", "tif", "tiff", "psd"] });
  if (!file) return [];
  return writeModal("Ditherkit palette", async (ctx) => {
    const before = activeDoc();
    const owner = new OwnedDocuments(ctx);
    const check = () => checkCancel(ctx);
    check();
    try {
      const alreadyOpen = Array.from(app.documents).find((doc) => doc.path && doc.path === file.nativePath);
      const doc = alreadyOpen ?? await app.open(file);
      if (!owner.wasOpen(doc)) await owner.track(doc);
      const bounds = canvasOf(doc);
      const raw = await readPixels({ docId: doc.id, layerId: null, name: file.name, historyId: historyId(doc) }, bounds, scaledSize(bounds, 400), check);
      const p = prepare(raw.image, {});
      const colors = extractPalette(p.rgb, p.alpha, n).map(toHex);
      check();
      if (!owner.wasOpen(doc)) await owner.close(doc);
      restoreDocument(before);
      return colors;
    } catch (error) {
      await owner.cleanup();
      if (!ctx.isCancelled) restoreDocument(before);
      throw error;
    }
  });
});

export const exportPaletteFile = async (name: string, colors: string[]): Promise<string> => {
  const file = await uxp.storage.localFileSystem.getFileForSaving(`${name.replace(/[^\w-]+/g, "-") || "palette"}.gpl`, { types: ["gpl"] });
  if (!file) return "Export cancelled.";
  await file.write(toGpl(name, colors.map((h) => parseHex(h)).filter((c): c is RGB => !!c)), { format: uxp.storage.formats.utf8 });
  return `Saved ${file.name}.`;
};

export const exportPresetsFile = async (json: string): Promise<string> => {
  const file = await uxp.storage.localFileSystem.getFileForSaving("ditherkit-presets.json", { types: ["json"] });
  if (!file) return "Export cancelled.";
  await file.write(json, { format: uxp.storage.formats.utf8 });
  return `Saved ${file.name}.`;
};

export const importPresetsFile = async (): Promise<string | null> => {
  const file = await uxp.storage.localFileSystem.getFileForOpening({ types: ["json"] });
  if (!file) return null;
  await checkImportSize(file);
  return (await file.read({ format: uxp.storage.formats.utf8 })) as string;
};

export const getSwatchColors = async (): Promise<{ foreground: string; background: string }> => {
  const hex = (c: any) => toHex([c.rgb.red, c.rgb.green, c.rgb.blue]);
  return { foreground: hex(app.foregroundColor), background: hex(app.backgroundColor) };
};

// ---------------------------------------------------------------- preferences

const PREFS_KEY = "ditherkit.prefs";
const OLD_PREFS_KEY = "ditherkit.v2.prefs"; // used by development builds; read once so saved presets carry over

export const loadPrefs = async (): Promise<string | null> => {
  return localStorage.getItem(PREFS_KEY) ?? localStorage.getItem(OLD_PREFS_KEY);
};

export const savePrefs = async (json: string): Promise<void> => {
  localStorage.setItem(PREFS_KEY, json);
};
