import { photoshop, uxp } from "../globals";

const { app, core, action, constants } = photoshop;
export type Document = typeof app.activeDocument;
export type Layer = Document["activeLayers"][number];
type Context = Parameters<Parameters<typeof core.executeAsModal>[0]>[0];
type Descriptor = Parameters<typeof action.batchPlay>[0][number];
type Job = { run: () => Promise<void>; supersede: () => void };

let running = false;
const pending = new Map<string, Job>();

// A modal (including the time Photoshop spends granting it) belongs to exactly one host job.
// Each preview lane keeps at most the newest pending request. A write is never superseded.
function enqueue<T>(lane: string, run: () => Promise<T>, superseded: () => T): Promise<T> {
  pending.get(lane)?.supersede();
  return new Promise((resolve, reject) => {
    pending.set(lane, {
      async run() { try { resolve(await run()); } catch (error) { reject(error); } },
      supersede() { try { resolve(superseded()); } catch (error) { reject(error); } },
    });
    void drain();
  });
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (pending.size) {
      const lane = pending.has("mutation") ? "mutation" : pending.keys().next().value as string;
      const job = pending.get(lane)!;
      pending.delete(lane);
      await job.run();
    }
  } finally {
    running = false;
  }
}

let mutation = false;
export function mutate<T>(run: () => Promise<T>): Promise<T> {
  if (mutation) return Promise.reject(new Error("Ditherkit is already running a Photoshop command. Wait for it to finish."));
  mutation = true;
  // Schedule the modal separately: a mutation may need a file picker before it can claim the
  // Photoshop modal slot. Keeping that picker outside the queue lets previews finish meanwhile.
  return (async () => {
    try { return await run(); } finally { mutation = false; }
  })();
}

export function writeModal<T>(name: string, fn: (ctx: Context) => Promise<T>): Promise<T> {
  return enqueue("mutation", () => core.executeAsModal(fn, { commandName: name }), () => {
    throw new Error("The Photoshop command was superseded.");
  });
}

export function previewJob<T>(lane: "source" | "preview" | "tiles", run: () => Promise<T>, superseded: () => T): Promise<T> {
  return enqueue(lane, run, superseded);
}

// Use only from previewJob: the caller already holds the serial queue.
export function readModal<T>(fn: (ctx: Context) => Promise<T>): Promise<T> {
  return core.executeAsModal(fn, { commandName: "Ditherkit preview" });
}

export function activeDoc(): Document | null {
  return app.documents.length ? app.activeDocument : null;
}

export function requireDocument(id?: number): Document {
  const doc = activeDoc();
  if (id !== undefined && id !== doc?.id) throw new Error("The document changed. Refresh Ditherkit and try again.");
  if (!doc) throw new Error("Open a document to start.");
  return doc;
}

export function validateRgb8(doc: Document): void {
  if (doc.mode !== constants.DocumentMode.RGB || doc.bitsPerChannel !== constants.BitsPerChannelType.EIGHT) {
    throw new Error("Ditherkit needs an RGB, 8-bit document. Use the document check to convert it.");
  }
}

export function historyId(doc: Document): number | undefined {
  return doc.activeHistoryState?.id;
}

export function selectedIds(doc: Document): number[] {
  return Array.from(doc.activeLayers, (layer) => layer.id);
}

export function layerList(doc: Document): Map<number, Layer> {
  const found = new Map<number, Layer>();
  const pending = Array.from(doc.layers);
  while (pending.length) {
    const layer = pending.pop()!;
    if (found.has(layer.id)) continue;
    found.set(layer.id, layer);
    if (layer.kind === constants.LayerKind.GROUP && layer.layers) {
      for (const child of Array.from(layer.layers)) pending.push(child);
    }
  }
  return found;
}

export class Cancelled extends Error {
  constructor() { super("Ditherkit cancelled the Photoshop operation."); }
}

export function checkCancel(ctx: Context, stopped = false): void {
  if (ctx.isCancelled || stopped) throw new Cancelled();
}

export function report(ctx: Context, value: number, commandName: string): void {
  ctx.reportProgress?.({ value, commandName });
}

export async function checkedAction(label: string, ...descriptors: Descriptor[]): Promise<Record<string, unknown>[]> {
  const results = await action.batchPlay(descriptors, {});
  if (!Array.isArray(results) || results.length !== descriptors.length) throw new Error(`Photoshop returned no result for ${label}.`);
  for (const result of results) {
    if (!result || typeof result !== "object") throw new Error(`Photoshop returned an invalid result for ${label}.`);
    if (result.result === -128) throw new Cancelled();
    if (String(result._obj).toLowerCase() === "error" || (typeof result.result === "number" && result.result !== 0)) {
      throw new Error(`Photoshop couldn't ${label}. ${result.message ?? ""}`.trim());
    }
  }
  return results;
}

export async function selectLayer(doc: Document, layer: Layer): Promise<void> {
  requireDocument(doc.id);
  if (doc.activeLayers.length === 1 && doc.activeLayers[0]?.id === layer.id) return;
  await checkedAction("select the layer", {
    _obj: "select", _target: [{ _ref: "layer", _id: layer.id }, { _ref: "document", _id: doc.id }], makeVisible: false,
  });
  if (requireDocument(doc.id).activeLayers[0]?.id !== layer.id) throw new Error("Photoshop selected a different layer.");
}

export async function withHistory<T>(ctx: Context, documentID: number, name: string, check: () => void, fn: () => Promise<T>): Promise<T> {
  check();
  const suspension = await ctx.hostControl.suspendHistory({ documentID, name });
  if (!suspension || suspension.historySuspensionID === 0xffffffff) throw new Error("Photoshop couldn’t suspend history for this document.");
  try {
    check();
    const result = await fn();
    check();
    await ctx.hostControl.resumeHistory(suspension, true);
    return result;
  } catch (error) {
    try {
      await ctx.hostControl.resumeHistory(suspension, false);
    } catch (rollbackError) {
      // Adobe rolls back remaining suspensions when this modal exits with an exception.
      throw new Error(`${String(error)} Photoshop could not confirm the history rollback (${String(rollbackError)}).`, { cause: error });
    }
    throw error;
  }
}

/** Only callers that just opened/created a document can hand it to this owner. Photoshop closes
 * registered documents on modal exit, including when cancellation disables the DOM APIs.
 */
export class OwnedDocuments {
  private readonly docs = new Map<number, Document>();
  private readonly initialIds: Set<number>;
  private readonly ctx: Context;
  constructor(ctx: Context) {
    this.ctx = ctx;
    this.initialIds = new Set(Array.from(app.documents, (doc) => doc.id));
  }
  async track(doc: Document): Promise<void> {
    if (this.initialIds.has(doc.id)) throw new Error("Photoshop returned an already-open document.");
    this.docs.set(doc.id, doc);
    await this.ctx.hostControl.registerAutoCloseDocument?.(doc.id);
  }
  wasOpen(doc: Document): boolean { return this.initialIds.has(doc.id); }
  async close(doc: Document): Promise<void> {
    if (!this.docs.has(doc.id)) return;
    await doc.closeWithoutSaving();
    this.docs.delete(doc.id);
  }
  async keep(check: () => void): Promise<void> {
    for (const id of this.docs.keys()) {
      check();
      await this.ctx.hostControl.unregisterAutoCloseDocument?.(id);
    }
    check();
    this.docs.clear();
  }
  async cleanup(): Promise<void> {
    for (const doc of this.docs.values()) {
      try {
        await this.close(doc);
      } catch {
        // Re-arm any document that was already unregistered by an interrupted batch commit.
        try { await this.ctx.hostControl.registerAutoCloseDocument?.(doc.id); } catch { /* Photoshop may already be cancelling. */ }
      }
    }
  }

  /** Check after modal exit, when Photoshop has had a chance to auto-close registered documents. */
  checkClosed(cause: unknown): void {
    const remaining = Array.from(app.documents).filter((doc) => this.docs.has(doc.id));
    if (remaining.length) {
      const names = remaining.map(({ title }) => `“${title}”`).join(", ");
      throw new Error(`Photoshop left these batch output documents open: ${names}.`, { cause });
    }
  }
}

export class StageLog {
  private readonly entries: string[] = [];
  async stage(message: string): Promise<void> {
    if (this.entries.length === 32) this.entries.shift();
    this.entries.push(`${new Date().toISOString().slice(11, 23)} ${message.slice(0, 240)}`);
    try {
      const folder = await uxp.storage.localFileSystem.getDataFolder();
      const file = await folder.createFile("ditherkit-debug.log", { overwrite: true });
      await file.write(this.entries.join("\n") + "\n", { format: uxp.storage.formats.utf8 });
    } catch { /* Logging must never affect a Photoshop operation. */ }
  }
}
