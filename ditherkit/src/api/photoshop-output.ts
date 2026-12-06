import { makeNearest, NO_COLOR, toHex, type RGB } from "@andreihuyoa/dither-engine";
import { photoshop } from "../globals";
import { OUTPUTS, outputRestriction, type Output, type Source } from "../shared/settings";
import { activeDoc, checkedAction, layerList, requireDocument, selectLayer, validateRgb8, type Document, type Layer, type OwnedDocuments } from "./photoshop-host";
import { area, height, intersect, putMask, putPixels, validBounds, width, type Bounds, type PixelRead } from "./photoshop-imaging";

const { app, constants } = photoshop;
// Photoshop stores every fill and mask in document history. Bound actual cropped writes as well
// as the number of native layers created in one command.
const MASK_PIXELS_BUDGET = 96_000_000;
const MASK_LAYERS_BUDGET = 128;

type Check = () => void;
interface ColorMask { index: number; bounds: Bounds }
export interface MaskBudget { pixels: number; layers: number }

export function validateOutput(output: Output, source: Source, batch = false): void {
  if (!OUTPUTS.some(({ id }) => id === output)) throw new Error("Choose a valid Ditherkit output.");
  const restriction = outputRestriction(source, output, batch);
  if (restriction) throw new Error(`${restriction}.`);
}

async function hasUserMask(doc: Document, layer: Layer): Promise<boolean> {
  const [descriptor] = await checkedAction("check the layer mask", {
    _obj: "get", _target: [{ _property: "hasUserMask" }, { _ref: "layer", _id: layer.id }, { _ref: "document", _id: doc.id }],
  });
  if (typeof descriptor.hasUserMask !== "boolean") {
    throw new Error("Photoshop couldn’t confirm whether this layer has a pixel mask. Choose another output.");
  }
  return descriptor.hasUserMask;
}

export async function ensureNoUserMask(doc: Document, layer: Layer): Promise<void> {
  if (await hasUserMask(doc, layer)) {
    throw new Error("This layer already has a pixel mask. Choose another output to preserve it.");
  }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function grayscale(result: PixelRead, clip: Bounds, check: Check): Promise<Uint8Array> {
  const { image, bounds } = result;
  const gray = new Uint8Array(area(clip));
  let i = 0, nextCheck = 0;
  for (let y = clip.top; y < clip.bottom; y++) {
    if (i >= nextCheck) { await tick(); check(); nextCheck = i + 262_144; }
    for (let x = clip.left; x < clip.right; x++) {
      const j = ((y - bounds.top) * image.width + x - bounds.left) * image.components;
      const lum = 0.2126 * image.data[j] + 0.7152 * image.data[j + 1] + 0.0722 * image.data[j + 2];
      gray[i++] = image.components === 4 ? lum * image.data[j + 3] / 255 : lum;
    }
  }
  return gray;
}

const colorKey = (r: number, g: number, b: number): number => (r << 16) | (g << 8) | b;

async function planMasks(result: PixelRead, clip: Bounds, colors: RGB[], budget: MaskBudget, check: Check) {
  if (!colors.length || colors.length >= NO_COLOR) throw new Error("Ditherkit produced an invalid color set.");
  const { image, bounds } = result;
  // Classify only canvas pixels and collect their extents in one cancellable pass.
  const indices = new Uint16Array(area(clip));
  const used = new Map<number, Bounds>();
  const exact = new Map(colors.map(([r, g, b], index) => [colorKey(r, g, b), index]));
  const nearest = makeNearest(colors);
  let i = 0, nextCheck = 0;
  for (let y = clip.top; y < clip.bottom; y++) {
    if (i >= nextCheck) { await tick(); check(); nextCheck = i + 262_144; }
    for (let x = clip.left; x < clip.right; x++) {
      const j = ((y - bounds.top) * image.width + x - bounds.left) * image.components;
      if (image.components === 4 && image.data[j + 3] === 0) { indices[i++] = NO_COLOR; continue; }
      const r = image.data[j], g = image.data[j + 1], b = image.data[j + 2];
      const index = exact.get(colorKey(r, g, b)) ?? nearest(r, g, b);
      indices[i++] = index;
      const box = used.get(index);
      if (box) {
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x + 1);
        box.bottom = y + 1;
      } else {
        used.set(index, { left: x, top: y, right: x + 1, bottom: y + 1 });
        if (budget.layers + used.size > MASK_LAYERS_BUDGET) {
          throw new Error("Color Layers would create too many masks. Choose fewer colors or a smaller source.");
        }
      }
    }
  }
  const masks: ColorMask[] = Array.from(used, ([index, bounds]) => ({ index, bounds })).sort((a, b) => b.index - a.index);
  const pixels = masks.reduce((sum, mask) => sum + area(mask.bounds), 0);
  if (budget.pixels + pixels > MASK_PIXELS_BUDGET) {
    throw new Error("Color Layers exceeds the mask memory budget. Choose fewer colors or crop the source.");
  }
  budget.layers += masks.length;
  budget.pixels += pixels;
  return { indices, masks };
}

async function colorMask(mask: ColorMask, result: PixelRead, clip: Bounds, indices: Uint16Array, check: Check): Promise<Uint8Array> {
  const { bounds, image } = result;
  const { left, top, right, bottom } = mask.bounds;
  const alpha = new Uint8Array(area(mask.bounds));
  let i = 0, nextCheck = 0;
  for (let y = top; y < bottom; y++) {
    if (i >= nextCheck) { await tick(); check(); nextCheck = i + 262_144; }
    for (let x = left; x < right; x++, i++) {
      if (indices[(y - clip.top) * width(clip) + x - clip.left] !== mask.index) continue;
      alpha[i] = image.components === 4 ? image.data[((y - bounds.top) * image.width + x - bounds.left) * 4 + 3] : 255;
    }
  }
  return alpha;
}

async function makeColorFill(doc: Document, color: RGB, usedIds: Set<number>): Promise<Layer> {
  requireDocument(doc.id);
  const c = color;
  const [response] = await checkedAction("create a solid color layer", {
    _obj: "make",
    _target: [{ _ref: "contentLayer" }],
    using: { _obj: "contentLayer", name: toHex(c).toUpperCase(), type: { _obj: "solidColorLayer", color: { _obj: "RGBColor", red: c[0], grain: c[1], blue: c[2] } } },
  });
  const fill = requireDocument(doc.id).activeLayers[0];
  const reportedId = response.layerID;
  if (!fill || !Number.isSafeInteger(fill.id) || fill.id < 0 || usedIds.has(fill.id)
      || fill.kind !== constants.LayerKind.SOLIDFILL || (reportedId !== undefined && reportedId !== fill.id)) {
    throw new Error("Photoshop didn’t select the new solid color layer. Ditherkit stopped before writing its mask.");
  }
  usedIds.add(fill.id);
  return fill;
}

async function writeCroppedMask(doc: Document, layer: Layer, gray: Uint8Array, bounds: Bounds, generated: boolean, check: Check): Promise<void> {
  const hadMask = await hasUserMask(doc, layer);
  if (hadMask && !generated) throw new Error("This layer already has a pixel mask. Choose another output to preserve it.");
  check();
  await selectLayer(doc, layer);
  check();
  // A fill can acquire a mask from Photoshop's defaults or the current pixel selection.
  // Start our own mask black so cropped writes cannot reveal areas outside the crop.
  if (hadMask) {
    await checkedAction("remove the generated layer mask", {
      _obj: "delete", _target: [{ _ref: "channel", _enum: "channel", _value: "mask" }], apply: false,
    });
  }
  check();
  await checkedAction("create a black layer mask", {
    _obj: "make", new: { _class: "channel" }, at: { _ref: "channel", _enum: "channel", _value: "mask" },
    using: { _enum: "userMaskEnabled", _value: "hideAll" },
  });
  check();
  await putMask(doc.id, layer.id, gray, bounds, check);
}

export async function writeLayerOutput(
  doc: Document, source: Layer | null, name: string, result: PixelRead, output: Output, colors: RGB[], canvas: Bounds,
  budget: MaskBudget, check: Check,
): Promise<string> {
  const guard = () => { check(); requireDocument(doc.id); };
  guard();
  if (output === "layer" || output === "replace") {
    if (source) await selectLayer(doc, source);
    guard();
    const existing = source ?? doc.layers[0];
    const existingIds = layerList(doc);
    const layer = await doc.createPixelLayer({ name });
    guard();
    if (!layer || existingIds.has(layer.id)) throw new Error("Photoshop couldn't create a new pixel layer.");
    if (existing) await layer.move(existing, constants.ElementPlacement.PLACEBEFORE);
    await putPixels(doc.id, layer.id, result.image, result.bounds, result.profile, guard);
    if (output === "replace" && source) source.visible = false;
    if (source) await selectLayer(doc, source);
    return output === "replace" ? `Added “${name}” and hid the original.` : `Added “${name}”.`;
  }

  const clip = intersect(canvas, result.bounds);
  if (!validBounds(clip)) throw new Error("The source has no pixels inside the document canvas for this output.");
  if (output === "mask" && source) {
    const gray = await grayscale(result, clip, guard);
    await writeCroppedMask(doc, source, gray, clip, false, guard);
    return `Masked “${source.name}” with the dither.`;
  }
  if (output !== "separate") throw new Error("Choose a valid Ditherkit layer output.");

  const { indices, masks } = await planMasks(result, clip, colors, budget, guard);
  if (!masks.length) throw new Error("There are no visible colors inside the document canvas.");
  const usedIds = new Set(layerList(doc).keys());
  if (source) await selectLayer(doc, source);
  guard();
  const group = await doc.createLayerGroup({ name: `${name} · colors` });
  guard();
  if (!group || usedIds.has(group.id) || group.kind !== constants.LayerKind.GROUP) {
    throw new Error("Photoshop couldn't create a new color group.");
  }
  usedIds.add(group.id);
  if (source) await group.move(source, constants.ElementPlacement.PLACEBEFORE);
  for (const mask of masks) {
    const gray = await colorMask(mask, result, clip, indices, guard);
    const fill = await makeColorFill(doc, colors[mask.index], usedIds);
    guard();
    await fill.move(group, constants.ElementPlacement.PLACEINSIDE);
    await writeCroppedMask(doc, fill, gray, mask.bounds, true, guard);
  }
  if (source) await selectLayer(doc, source);
  return `Added ${masks.length} color layers in “${name} · colors”.`;
}

export async function writeDocument(
  owner: OwnedDocuments, name: string, result: PixelRead, frame: Bounds, resolution: number, check: Check,
): Promise<Document> {
  check();
  const doc = await app.createDocument({
    width: width(frame), height: height(frame), resolution,
    mode: constants.NewDocumentMode.RGB, depth: 8, fill: constants.DocumentFill.TRANSPARENT, name,
  });
  if (!doc) throw new Error("Photoshop couldn't create the new document.");
  await owner.track(doc);
  const guard = () => { check(); requireDocument(doc.id); };
  guard();
  validateRgb8(doc);
  const at = {
    left: result.bounds.left - frame.left, top: result.bounds.top - frame.top,
    right: result.bounds.right - frame.left, bottom: result.bounds.bottom - frame.top,
  };
  if (doc.width !== width(frame) || doc.height !== height(frame)
      || at.left < 0 || at.top < 0 || at.right > doc.width || at.bottom > doc.height) {
    throw new Error("Photoshop created a document with unexpected dimensions.");
  }
  const layer = doc.layers[0];
  if (!layer) throw new Error("Photoshop created a document without a pixel layer.");
  await putPixels(doc.id, layer.id, result.image, at, result.profile, guard);
  return doc;
}

export function restoreDocument(doc: Document | null): void {
  if (doc && activeDoc()?.id !== doc.id && Array.from(app.documents).some((open) => open.id === doc.id)) {
    app.activeDocument = doc;
  }
}
