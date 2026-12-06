import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test, beforeEach } from "node:test";
import { inflateSync } from "node:zlib";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.includes("/ditherkit/src/")) {
      return nextResolve(specifier + ".ts", context);
    }
    return nextResolve(specifier, context);
  },
});

const rect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
const layer = (id, bounds, kind = "pixel") => ({ id, name: `Layer ${id}`, kind, bounds, boundsNoEffects: bounds, visible: true, move() {} });
const makeDoc = (id, width = 8, height = 8, layers = [layer(10, rect(0, 0, width, height))]) => ({
  id, width, height, layers, activeLayers: layers.slice(0, 1), activeHistoryState: { id: 1 },
  title: `Document ${id}`, mode: "rgb", bitsPerChannel: 8, colorProfileName: "sRGB", resolution: 72,
  async createPixelLayer() { const l = layer(++nextId, rect(0, 0, 1, 1)); this.layers.unshift(l); this.activeLayers = [l]; return l; },
  async createLayerGroup() { const l = layer(++nextId, rect(0, 0, 1, 1), "group"); l.layers = []; this.layers.unshift(l); record.push(["group", l.id]); return l; },
  async closeWithoutSaving() {
    record.push(["close", this.id]);
    await onClose(this.id);
    app.documents = app.documents.filter((doc) => doc.id !== this.id);
  },
});
let doc, other, record, nextId, onModal, onRead, onWrite, onAction, notification, onOpen, onSaveDialog, onGetData, onTrace, onPng, level, autoClose, imageBytes, progress, maskState, runs, reads, onRegister, onUnregister, onClose;
const app = {
  documents: [], activeDocument: null,
  async createDocument({ width, height }) {
    const created = makeDoc(++nextId, width, height);
    created.saveAs = { async png(file) { record.push(["save", created.id, file.name]); await onPng(); } };
    this.documents.push(created);
    this.activeDocument = created;
    record.push(["createDocument", created.id]);
    return created;
  },
  async open(file) { return onOpen(file); },
};
const storage = {
  formats: { utf8: "utf8" },
  localFileSystem: {
    async getDataFolder() {
      return { async createFile() { return { async write(trace) { record.push(["trace", trace]); await onTrace(trace); } }; } };
    },
    async getFileForSaving() { return onSaveDialog(); },
    async getFileForOpening() { return { name: "palette.png", nativePath: "/palette.png" }; },
  },
};
const host = {
  app,
  constants: { DocumentMode: { RGB: "rgb" }, BitsPerChannelType: { EIGHT: 8 }, LayerKind: { GROUP: "group", SOLIDFILL: "solidColor" }, ElementPlacement: { PLACEBEFORE: "before", PLACEINSIDE: "inside" }, NewDocumentMode: { RGB: "rgb" }, DocumentFill: { TRANSPARENT: "transparent" }, ChangeMode: { RGB: "rgb" } },
  core: {
    async executeAsModal(fn) {
      assert.equal(++runs, 1, "host must serialize modal callbacks");
      const ctx = {
        isCancelled: false,
        reportProgress(value) { progress.push(value); },
        hostControl: {
          async suspendHistory({ documentID }) { record.push(["suspend", documentID]); return { documentID }; },
          async resumeHistory(_, commit = true) { record.push(["resume", commit]); },
          async registerAutoCloseDocument(id) {
            await onRegister(id);
            autoClose.add(id);
            record.push(["register", id]);
          },
          async unregisterAutoCloseDocument(id) {
            autoClose.delete(id);
            record.push(["unregister", id]);
            await onUnregister(id);
          },
        },
      };
      try { await onModal(ctx); return await fn(ctx); }
      finally {
        runs--;
        for (const id of autoClose) await app.documents.find((d) => d.id === id)?.closeWithoutSaving();
        autoClose.clear();
      }
    },
  },
  action: {
    async addNotificationListener(_, callback) { notification = callback; },
    async removeNotificationListener(_, callback) {
      assert.equal(notification, callback);
      notification = undefined;
    },
    async batchPlay([descriptor]) {
      record.push(["action", descriptor]);
      const overridden = onAction(descriptor);
      if (overridden) return overridden;
      if (descriptor._obj === "make" && descriptor._target?.[0]?._ref === "contentLayer") {
        const fill = layer(++nextId, rect(0, 0, 1, 1), "solidColor");
        app.activeDocument.layers.unshift(fill);
        app.activeDocument.activeLayers = [fill];
        return [{ layerID: fill.id }];
      }
      if (descriptor._obj === "get") return [{ hasUserMask: maskState }];
      if (descriptor._obj === "select") {
        const selected = app.activeDocument.layers.find((l) => l.id === descriptor._target[0]._id);
        app.activeDocument.activeLayers = [selected];
      }
      return [{}];
    },
  },
  imaging: {
    async getPixels(opts) {
      record.push(["read", opts]);
      const fixed = await onRead(opts);
      const b = fixed ?? opts.sourceBounds ?? doc.layers[0].bounds;
      const w = b.right - b.left, h = b.bottom - b.top;
      const width = opts.targetSize?.width ?? w;
      const height = opts.targetSize?.height ?? (opts.targetSize?.width ? Math.max(1, Math.round(h * width / w)) : h);
      const scale = 2 ** level;
      return {
        sourceBounds: { left: Math.floor(b.left / scale), top: Math.floor(b.top / scale), right: Math.ceil(b.right / scale), bottom: Math.ceil(b.bottom / scale) },
        level,
        imageData: {
          width, height, components: 4, colorProfile: "sRGB", componentSize: 8,
          async getData() { reads++; await onGetData(); return imageBytes ?? new Uint8Array(width * height * 4).fill(255); },
          dispose() { record.push(["disposeRead"]); },
        },
      };
    },
    async createImageDataFromBuffer(buffer, opts) {
      record.push(["nativeBuffer", opts, buffer]);
      return { dispose() { record.push(["disposeWrite"]); } };
    },
    async putPixels(options) { record.push(["write", options]); await onWrite(); },
    async putLayerMask(options) { record.push(["mask", options]); await onWrite(); },
  },
};
globalThis.require = (name) => name === "uxp" ? { host: { name: "Photoshop" }, storage } : name === "photoshop" ? host : {};
const api = await import("../src/api/photoshop.ts");
const { DEFAULT_SETTINGS } = await import("../src/shared/settings.ts");

beforeEach(() => {
  nextId = 100;
  doc = makeDoc(1);
  other = makeDoc(2);
  Object.assign(app, { documents: [doc, other], activeDocument: doc });
  record = [];
  progress = [];
  runs = 0;
  reads = 0;
  level = 0;
  imageBytes = undefined;
  maskState = false;
  autoClose = new Set();
  onModal = onRead = onWrite = onAction = onSaveDialog = onGetData = onTrace = onPng = () => {};
  onRegister = onUnregister = onClose = () => {};
  onOpen = () => other;
  api.setListeners(null, null);
  api.setPanelVisible?.(false);
  api.setPanelVisible?.(true);
});

test("source capture refuses a switch away from the document checked by the panel", async () => {
  const { documentId } = await api.getStatus("layer");
  app.activeDocument = other;
  await assert.rejects(api.loadSource("layer", documentId), /document changed/i);
  assert.equal(reads, 0);
});

test("teardown removes the Photoshop action listener and the next panel can register again", async () => {
  await api.getStatus("layer");
  assert.equal(typeof notification, "function");
  api.disposeNotifications();
  await Promise.resolve();
  assert.equal(notification, undefined);
  await api.getStatus("layer");
  assert.equal(typeof notification, "function");
});

test("oversized palette and preset files are refused before they are read", async (t) => {
  const pick = storage.localFileSystem.getFileForOpening;
  t.after(() => { storage.localFileSystem.getFileForOpening = pick; });
  storage.localFileSystem.getFileForOpening = async () => ({
    name: "oversized.json",
    async getMetadata() { return { size: 4 * 1024 * 1024 + 1 }; },
    async read() { assert.fail("oversized file must not be read"); },
  });
  await assert.rejects(api.importPaletteFile(), /no larger than 4 MiB/);
  await assert.rejects(api.importPresetsFile(), /no larger than 4 MiB/);
});

const ops = (kind) => record.filter(([op]) => op === kind).map(([, ...rest]) => rest);
const viewport = (zoom, width, height, cx = null, cy = null) => ({ zoom, width, height, cx, cy });

test("100% preview requests a bounded ROI on a 24 MP layer", async () => {
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(-100, 20, 6000, 4000);
  await api.loadSource("layer");
  record = [];
  const view = await api.renderPreview(DEFAULT_SETTINGS, viewport(1, 300, 200, 2000, 1800));
  assert.deepEqual(view.view, { x: 1850, y: 1700, w: 300, h: 200, scale: 1 });
  assert.deepEqual(ops("read").map(([options]) => options.sourceBounds), [rect(1850, 1700, 300, 200)]);
});

test("apply checks the document in the acquired modal and never writes to its replacement", async () => {
  await api.loadSource("layer");
  onModal = () => { app.activeDocument = other; };
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "layer"), /document changed|source changed/i);
  assert.equal(ops("write").length, 0);
  assert.equal(ops("suspend").length, 0);
});

test("a failed write rolls back history and disposes its native buffer", async () => {
  await api.loadSource("layer");
  onWrite = () => { throw new Error("native write failed"); };
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "layer"), /native write failed/);
  assert.deepEqual(ops("resume"), [[false]]);
  assert.equal(ops("disposeWrite").length, 1);
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function decodePreview(url) {
  const png = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const chunks = [];
  for (let i = 8; i < png.length;) {
    const length = png.readUInt32BE(i);
    if (png.toString("ascii", i + 4, i + 8) === "IDAT") chunks.push(png.subarray(i + 8, i + 8 + length));
    i += length + 12;
  }
  const rows = inflateSync(Buffer.concat(chunks));
  const stride = width * 4 + 1;
  return { width, height, alpha: (x, y) => rows[y * stride + 1 + 4 * x + 3] };
}

test("zoom uses pyramid coordinates, keeps the viewport anchored, and reuses the same ROI", async () => {
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(-101, -9, 10_000, 10_000);
  const { revision } = await api.loadSource("layer");
  record = [];
  level = 2;
  onRead = ({ sourceBounds: b }) => rect(b.left + 100, b.top, b.right - b.left - 100, b.bottom - b.top);
  const vp = viewport(0.25, 300, 200, 499, 391);
  const settings = { ...DEFAULT_SETTINGS, pixelSize: 3 };
  const first = await api.renderPreview(settings, vp, revision);
  const again = await api.renderPreview({ ...settings, invert: true }, vp, revision);
  assert.deepEqual(ops("read").map(([options]) => options.sourceBounds), [rect(-101, -9, 1200, 801)]);
  assert.deepEqual(first.view, { x: -101, y: -9, w: 1200, h: 800, scale: 560 / 1200 });
  assert.ok(first.url.length + first.beforeUrl.length <= (4 << 20));
  assert.equal(first.beforeUrl, again.beforeUrl);
  const before = decodePreview(first.beforeUrl);
  assert.equal(before.alpha(0, 0), 0);
  assert.equal(before.alpha(before.width - 1, before.height - 1), 255);
});

test("fit uses the long edge to describe a thin source's sample scale", async () => {
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(0, 0, 1, 10_000);
  const info = await api.loadSource("layer");
  assert.equal(info.fitScale, 560 / 10_000);
  const fit = await api.renderPreview(DEFAULT_SETTINGS, viewport("fit", 300, 300), info.revision);
  assert.deepEqual(fit.view, { x: 0, y: 0, w: 1, h: 10_000, scale: 560 / 10_000 });
});

test("larger full effects stop before the native read, while a normal 24 MP operation passes preflight", async () => {
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(0, 0, 10_000, 10_000);
  await api.loadSource("layer");
  record = [];
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "layer"), /memory budget/i);
  assert.equal(ops("read").length, 0);
  assert.equal(ops("suspend").length, 0);
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(0, 0, 6000, 4000);
  await api.loadSource("layer");
  record = [];
  onRead = () => { throw new Error("stop before allocating the full mock buffer"); };
  await assert.rejects(api.applyDither({ ...DEFAULT_SETTINGS, mode: "rgb" }, "layer"), /stop before allocating/);
  assert.deepEqual(ops("read").map(([options]) => options.sourceBounds), [rect(0, 0, 6000, 4000)]);
  assert.match(record[0][1], /read document=1 layer=10 6000x4000/);
});

test("invalid native bounds are rejected before getData and the native image is disposed", async () => {
  onRead = () => rect(-1, 0, 9, 8);
  await assert.rejects(api.loadSource("layer"), /pixel dimensions or bounds/);
  assert.equal(reads, 0);
  assert.equal(ops("disposeRead").length, 1);
});

test("bad native buffer lengths are refused and the read buffer is disposed", async () => {
  imageBytes = new Uint8Array(7);
  await assert.rejects(api.loadSource("layer"), /invalid 8-bit pixel buffer/);
  assert.equal(reads, 1);
  assert.equal(ops("disposeRead").length, 1);
});

test("fit, zoom and apply reuse an exact small source without retaining a full-size read", async () => {
  const { revision } = await api.loadSource("layer");
  await api.renderPreview(DEFAULT_SETTINGS, viewport("fit", 300, 200), revision);
  await api.renderPreview(DEFAULT_SETTINGS, viewport(1, 4, 4), revision);
  await api.applyDither(DEFAULT_SETTINGS, "layer", revision);
  assert.equal(ops("read").length, 1);
  assert.deepEqual(ops("resume"), [[true]]);
  assert.equal(ops("disposeWrite").length, 1);
});

test("checks history and selected layer after render, before opening the write transaction", async () => {
  const { revision } = await api.loadSource("layer");
  onTrace = (trace) => {
    if (trace.includes("write output=")) doc.activeHistoryState.id = 9;
  };
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "layer", revision), /source changed/i);
  assert.equal(ops("suspend").length, 0);
  assert.equal(ops("write").length, 0);
});

test("revisions and panel visibility invalidate old preview data and mutating calls", async () => {
  const { revision } = await api.loadSource("layer");
  const same = await api.loadSource("layer");
  assert.ok(same.revision > revision);
  assert.equal(await api.renderPreview(DEFAULT_SETTINGS, viewport("fit", 300, 200), revision), null);
  assert.deepEqual(await api.renderTiles(DEFAULT_SETTINGS, ["atkinson"], revision), []);
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "layer", revision), /source changed/i);
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "layer", revision), /source changed/i);
  api.setPanelVisible(false);
  assert.equal(await api.renderPreview(DEFAULT_SETTINGS, viewport("fit", 300, 200), same.revision), null);
  api.setPanelVisible(true);
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "layer", same.revision), /source changed/i);
});

test("one mutation owns the wait and intervening user notifications are forwarded", async () => {
  const events = [];
  api.setListeners((event) => events.push(event), null);
  const { revision } = await api.loadSource("layer");
  const entered = deferred(), gate = deferred();
  onModal = async () => { entered.resolve(); await gate.promise; };
  const first = api.applyDither(DEFAULT_SETTINGS, "layer", revision);
  await entered.promise;
  try {
    await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "layer", revision), /already running/);
    notification("historyStateChanged", {});
    assert.deepEqual(events, ["historyStateChanged"]);
  } finally { gate.resolve(); }
  await assert.rejects(first, /source changed/i);
  assert.equal(ops("write").length, 0);
});

test("preview requests coalesce during an in-flight modal read", async () => {
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(0, 0, 4000, 2000);
  const { revision } = await api.loadSource("layer");
  record = [];
  const entered = deferred(), gate = deferred();
  onRead = async () => { entered.resolve(); await gate.promise; };
  const first = api.renderPreview(DEFAULT_SETTINGS, viewport(1, 200, 100, 1000, 1000), revision);
  await entered.promise;
  const second = api.renderPreview(DEFAULT_SETTINGS, viewport(1, 200, 100, 1200, 1000), revision);
  const third = api.renderPreview(DEFAULT_SETTINGS, viewport(1, 200, 100, 1300, 1000), revision);
  gate.resolve();
  assert.equal(await first, null);
  assert.equal(await second, null);
  assert.equal((await third).view.x, 1200);
  assert.deepEqual(ops("read").map(([options]) => options.sourceBounds.left), [900, 1200]);
});

test("Apply refuses a pixel mask the user already owns", async () => {
  await api.loadSource("layer");
  maskState = true;
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "mask"), /already has a pixel mask/);
  assert.equal(ops("mask").length, 0);
  assert.equal(ops("suspend").length, 0);
});

test("Photoshop action errors and uncertain layer identity stop color writes and roll history back", async (t) => {
  for (const [name, response, expected] of [
    ["action error", [{ _obj: "error", result: 8, message: "Cannot make content layer" }], /Cannot make content layer/],
    ["stale selection", [{}], /didn’t select the new solid color layer/],
  ]) {
    await t.test(name, async () => {
      await api.loadSource("layer");
      onAction = (d) => d._target?.[0]?._ref === "contentLayer" ? response : undefined;
      const writes = ops("mask").length, before = ops("resume").length;
      await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "separate"), expected);
      assert.equal(ops("mask").length, writes);
      assert.deepEqual(ops("resume").slice(before), [[false]]);
    });
  }
});

test("Color Layers clips to the canvas and preserves indices 255 and 511 independently of transparency", async () => {
  doc.width = doc.height = 10_000;
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(-1, 0, 5, 1);
  imageBytes = new Uint8Array([
    255, 0, 255, 255,
    109, 255, 255, 120,
    109, 255, 255, 0,
    255, 255, 255, 200,
    109, 255, 255, 80,
  ]);
  await api.loadSource("layer");
  const settings = { ...DEFAULT_SETTINGS, mode: "rgb", rgbLevels: 8, strength: 0 };
  assert.match((await api.applyDither(settings, "separate")).message, /Added 2 color layers/);
  const fills = ops("action").map(([d]) => d).filter((d) => d._target?.[0]?._ref === "contentLayer");
  assert.deepEqual(fills.map((d) => d.using.name), ["#FFFFFF", "#6DFFFF"]);
  assert.deepEqual(ops("nativeBuffer").map(([opts, data]) => [opts.width, opts.height, [...data]]), [[1, 1, [200]], [4, 1, [120, 0, 0, 80]]]);
  assert.deepEqual(ops("mask").map(([opts]) => [opts.targetBounds, opts.replace]), [[rect(2, 0, 1, 1), false], [rect(0, 0, 4, 1), false]]);
  assert.equal(ops("action").filter(([d]) => d.using?._value === "hideAll").length, 2);
  assert.deepEqual(ops("resume"), [[true]]);
});

test("RGB8 is required even when running Batch directly", async () => {
  doc.bitsPerChannel = 16;
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "layer"), /RGB, 8-bit/);
  assert.equal(ops("read").length, 0);
  assert.equal(ops("suspend").length, 0);
});

function selectTwo() {
  doc.layers.push(layer(11, rect(0, 0, 8, 8)));
  doc.activeLayers = doc.layers.slice();
}

test("batch rolls back the first layer when the second native write fails", async () => {
  selectTwo();
  const counts = [];
  api.setListeners(null, (done, total) => counts.push([done, total]));
  onWrite = () => { if (ops("write").length === 2) throw new Error("second write failed"); };
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "layer"), /second write failed/);
  assert.deepEqual(ops("resume"), [[false]]);
  assert.deepEqual(ops("disposeWrite"), [[], []]);
  assert.deepEqual(counts, [[0, 2], [1, 2]]);
  assert.ok(progress.length >= 3);
});

test("Stop Batch rolls back history, and a modal cancellation aborts before a write", async () => {
  selectTwo();
  api.setListeners(null, (done) => { if (done === 1) void api.stopBatch(); });
  assert.match(await api.ditherSelected(DEFAULT_SETTINGS, "layer"), /cancelled.*rolled back/i);
  assert.deepEqual(ops("resume"), [[false]]);
  record = [];
  onModal = (ctx) => { onGetData = () => { ctx.isCancelled = true; }; };
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "layer"), /cancelled/i);
  assert.equal(ops("write").length, 0);
  assert.equal(ops("disposeRead").length, 1);
  assert.deepEqual(ops("resume"), [[false]]);
});

test("Batch rejects a changed secondary selection even when the preview's primary layer is unchanged", async () => {
  selectTwo();
  const originalSelection = [...doc.activeLayers];
  const replacement = layer(12, rect(0, 0, 8, 8));
  doc.layers.push(replacement);
  const { revision } = await api.loadSource("layer");
  doc.activeLayers = [originalSelection[0], replacement];
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "replace", revision), /source changed/i);
  assert.equal(ops("write").length, 0);
  assert.equal(ops("suspend").length, 0);
  assert.ok(doc.layers.every(({ visible }) => visible));

  doc.activeLayers = originalSelection;
  onModal = () => { doc.activeLayers = [originalSelection[0], replacement]; };
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "replace", revision), /source changed/i);
  assert.equal(ops("write").length, 0);
});

test("document output keeps only completed documents and cleans up a failed batch", async () => {
  selectTwo();
  onWrite = () => { if (ops("write").length === 2) throw new Error("second output failed"); };
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "document"), /second output failed/);
  assert.deepEqual(ops("register"), [[101], [102]]);
  assert.deepEqual(ops("close"), [[101], [102]]);
  assert.deepEqual(app.documents.map((d) => d.id), [1, 2]);

  record = [];
  onWrite = () => {};
  await api.loadSource("layer");
  assert.match((await api.applyDither(DEFAULT_SETTINGS, "document")).message, /Opened/);
  assert.deepEqual(ops("unregister"), [[103]]);
  assert.equal(ops("close").length, 0);
});

test("a cancelled Batch reports an output left open after auto-close and recovery both fail", async () => {
  selectTwo();
  onUnregister = async (id) => {
    if (id !== 101) return;
    await api.stopBatch();
    onClose = (openId) => { if (openId === id) throw new Error("close failed"); };
    onRegister = (openId) => { if (openId === id) throw new Error("registration failed"); };
  };
  await assert.rejects(api.ditherSelected(DEFAULT_SETTINGS, "document"), /output documents open: “Document 101”/);
  assert.ok(app.documents.some(({ id }) => id === 101));
  assert.ok(!app.documents.some(({ id }) => id === 102));
});

test("PNG failure closes its temporary document and restores the original", async () => {
  await api.loadSource("layer");
  onSaveDialog = () => ({ name: "result.png" });
  onPng = () => { throw new Error("PNG save failed"); };
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "png"), /PNG save failed/);
  assert.deepEqual(ops("register"), [[101]]);
  assert.deepEqual(ops("close"), [[101]]);
  assert.equal(app.activeDocument.id, 1);
  assert.deepEqual(app.documents.map((d) => d.id), [1, 2]);
});

test("palette sampling leaves an already-open CMYK document as it was", async () => {
  other.mode = "cmyk";
  other.bitsPerChannel = 16;
  other.path = "/palette.png";
  other.changeMode = () => { throw new Error("an existing document must never be converted"); };
  onOpen = () => { throw new Error("the file is already open"); };
  assert.deepEqual(await api.importPaletteFromImage(4), ["#ffffff"]);
  assert.equal(ops("read")[0][0].documentID, 2);
  assert.equal(ops("read")[0][0].componentSize, 8);
  assert.equal(ops("close").length, 0);
  assert.equal(other.bitsPerChannel, 16);
  assert.equal(app.activeDocument.id, 1);
});

test("a failed palette read closes only the newly opened document", async () => {
  const created = makeDoc(3);
  onOpen = () => { app.documents.push(created); app.activeDocument = created; return created; };
  onRead = () => { throw new Error("palette read failed"); };
  await assert.rejects(api.importPaletteFromImage(4), /palette read failed/);
  assert.deepEqual(ops("register"), [[3]]);
  assert.deepEqual(ops("close"), [[3]]);
  assert.equal(app.activeDocument.id, 1);
});

test("document fixes recheck the status document after acquisition", async () => {
  const status = await api.getStatus("layer");
  assert.equal(status.documentId, doc.id);
  onModal = () => { app.activeDocument = other; };
  await assert.rejects(api.fixIssue("bits", status.documentId), /document changed/i);
  assert.equal(ops("suspend").length, 0);
});

test("extreme numeric zoom cannot request an oversized ROI or bridge pair", async () => {
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(0, 0, 20_000, 20_000);
  const { revision } = await api.loadSource("layer");
  record = [];
  const preview = await api.renderPreview(DEFAULT_SETTINGS, viewport(0.25, 100_000, 100_000), revision);
  const { sourceBounds, targetSize } = ops("read")[0][0];
  assert.deepEqual(sourceBounds, rect(8000, 8000, 4000, 4000));
  assert.deepEqual(targetSize, { width: 560, height: 560 });
  assert.ok(preview.url.length + preview.beforeUrl.length < (4 << 20));
});

test("Color Layers rejects a plan with more than 128 actually used masks before making a group", async () => {
  const values = [0, 36, 73, 109, 146, 182, 219, 255];
  doc.width = 129;
  doc.layers[0].bounds = doc.layers[0].boundsNoEffects = rect(0, 0, 129, 1);
  imageBytes = new Uint8Array(Array.from({ length: 129 }, (_, i) => [
    values[i >> 6], values[(i >> 3) & 7], values[i & 7], 255,
  ]).flat());
  await api.loadSource("layer");
  const settings = { ...DEFAULT_SETTINGS, mode: "rgb", rgbLevels: 8, strength: 0 };
  await assert.rejects(api.applyDither(settings, "separate"), /too many masks/);
  assert.equal(ops("group").length, 0);
  assert.equal(ops("mask").length, 0);
  assert.deepEqual(ops("resume"), [[false]]);
});

test("a PNG picker cannot send output to a document selected while the picker was open", async () => {
  const { revision } = await api.loadSource("layer");
  onSaveDialog = () => { app.activeDocument = other; return { name: "result.png" }; };
  await assert.rejects(api.applyDither(DEFAULT_SETTINGS, "png", revision), /document changed/i);
  assert.equal(ops("createDocument").length, 0);
  assert.equal(ops("save").length, 0);
});
