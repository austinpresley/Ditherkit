import type { Pixels } from "@andreihuyoa/dither-engine";
import { photoshop } from "../globals";
import type { Viewport } from "../shared/settings";

const { imaging } = photoshop;

export interface Bounds { left: number; top: number; right: number; bottom: number }
export interface Size { width: number; height: number }
export interface PixelRead { image: Pixels; bounds: Bounds; profile: string }
export interface PixelTarget { docId: number; layerId: number | null; name: string; historyId?: number }
type Check = () => void;

export const PREVIEW_MAX = 560;
export const PREVIEW_URL_BUDGET = 4 * 1024 * 1024; // Pair of stored-deflate RGBA PNGs, Base64.
const ZOOM_MAX_READ_PIXELS = 16_000_000;
const ZOOM_MAX_READ_SIDE = 8192;
const FULL_MAX_PIXELS = 32_000_000;
const FULL_MAX_SIDE = 30_000;
const WORKING_BYTES = 512 * 1024 * 1024;

export const width = (b: Bounds): number => b.right - b.left;
export const height = (b: Bounds): number => b.bottom - b.top;
export const area = (b: Bounds): number => width(b) * height(b);
export const equalBounds = (a: Bounds, b: Bounds): boolean =>
  a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

function validCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && Math.abs(value) <= 0x7fffffff;
}

export function validBounds(b: Bounds): boolean {
  return !!b && [b.left, b.top, b.right, b.bottom].every(validCoordinate)
    && width(b) > 0 && height(b) > 0 && Number.isSafeInteger(area(b));
}

export function integerBounds(b: Bounds, name: string): Bounds {
  if (!b || !(b.right > b.left && b.bottom > b.top)) throw new Error(`“${name}” has no pixel bounds.`);
  const rounded = { left: Math.floor(b.left), top: Math.floor(b.top), right: Math.ceil(b.right), bottom: Math.ceil(b.bottom) };
  if (!validBounds(rounded)) throw new Error(`Photoshop reported invalid bounds for “${name}”.`);
  return rounded;
}

export function intersect(a: Bounds, b: Bounds): Bounds {
  return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
}

export function scaledSize(bounds: Bounds, max: number): Size {
  const scale = Math.min(1, max / Math.max(width(bounds), height(bounds)));
  return { width: Math.max(1, Math.round(width(bounds) * scale)), height: Math.max(1, Math.round(height(bounds) * scale)) };
}

export function sampleScale(size: Size, bounds: Bounds): number {
  return width(bounds) >= height(bounds) ? size.width / width(bounds) : size.height / height(bounds);
}

export function previewRoi(bounds: Bounds, vp: Viewport, pixel: number): { view: Bounds; read: Bounds } {
  if (!vp || typeof vp.zoom !== "number" || !Number.isFinite(vp.zoom) || vp.zoom < 0.25 || vp.zoom > 8
      || !Number.isFinite(vp.width) || !Number.isFinite(vp.height) || vp.width <= 0 || vp.height <= 0
      || (vp.cx !== null && !Number.isFinite(vp.cx)) || (vp.cy !== null && !Number.isFinite(vp.cy))) {
    throw new Error("The preview viewport is invalid.");
  }
  const requestedWidth = Math.min(width(bounds), ZOOM_MAX_READ_SIDE, Math.ceil(vp.width / vp.zoom));
  const requestedHeight = Math.min(height(bounds), ZOOM_MAX_READ_SIDE, Math.ceil(vp.height / vp.zoom));
  const limit = Math.min(1, Math.sqrt(ZOOM_MAX_READ_PIXELS / (requestedWidth * requestedHeight)));
  const w = Math.max(1, Math.floor(requestedWidth * limit));
  const h = Math.max(1, Math.floor(requestedHeight * limit));
  const cx = vp.cx ?? (bounds.left + bounds.right) / 2;
  const cy = vp.cy ?? (bounds.top + bounds.bottom) / 2;
  const left = Math.max(bounds.left, Math.min(bounds.right - w, Math.round(cx - w / 2)));
  const top = Math.max(bounds.top, Math.min(bounds.bottom - h, Math.round(cy - h / 2)));
  const view = { left, top, right: left + w, bottom: top + h };
  const aligned = alignToPixelGrid(view, bounds, pixel);
  const bounded = area(aligned) <= ZOOM_MAX_READ_PIXELS && Math.max(width(aligned), height(aligned)) <= ZOOM_MAX_READ_SIDE;
  // At a heavily downsampled zoom, prefer the native-read limit over padding partial blocks.
  return { view, read: bounded ? aligned : view };
}

export function alignToPixelGrid(b: Bounds, origin: Bounds, p: number): Bounds {
  const start = (x: number, zero: number) => zero + Math.floor((x - zero) / p) * p;
  const end = (x: number, zero: number) => zero + Math.ceil((x - zero) / p) * p;
  return intersect({
    left: start(b.left, origin.left), top: start(b.top, origin.top),
    right: end(b.right, origin.left), bottom: end(b.bottom, origin.top),
  }, origin);
}

/** Estimate plugin working memory before asking Photoshop to allocate a full-resolution buffer.
 * Full-size RGBA input/output + native staging (12 bytes/pixel), plus the engine's prepared
 * RGB/alpha, work RGB and quantization planes at the output-pixel grid. Denoise/sharpen and
 * rounded edges get separate scratch allowances. The estimate excludes Photoshop's document,
 * compositor, history and allocator overhead. Color masks have their own write budget.
 */
export function preflightFull(bounds: Bounds, pixel: number, rgb: boolean, filter: boolean, rounded: boolean): void {
  const w = width(bounds), h = height(bounds), count = area(bounds);
  const grid = Math.ceil(w / pixel) * Math.ceil(h / pixel);
  const bytes = count * (12 + (rounded && pixel > 1 ? 3 : 0)) + grid * ((rgb ? 10 : 9) + (filter ? 3 : 0));
  if (w > FULL_MAX_SIDE || h > FULL_MAX_SIDE || count > FULL_MAX_PIXELS) {
    throw new Error(`This ${w}×${h} source exceeds Ditherkit’s full-size memory budget. Use at most 32 megapixels and 30,000 pixels per side.`);
  }
  if (bytes > WORKING_BYTES) {
    throw new Error(`These settings exceed Ditherkit’s full-size memory budget at ${w}×${h}. Increase Pixel Size, crop the source, or use a smaller layer.`);
  }
}

export async function readPixels(target: PixelTarget, request: Bounds, size: Size | undefined, check: Check, allowEmpty = false): Promise<PixelRead> {
  if (!validBounds(request)) throw new Error("The requested pixel bounds are invalid.");
  if (!validId(target.docId) || (target.layerId !== null && !validId(target.layerId))
      || (target.historyId !== undefined && !validId(target.historyId))) {
    throw new Error("Photoshop returned an invalid source identifier.");
  }
  const scaled = !!size && (size.width < width(request) || size.height < height(request));
  const params: Parameters<typeof imaging.getPixels>[0] & { historyStateID?: number } = {
    documentID: target.docId, sourceBounds: request, componentSize: 8, colorSpace: "RGB",
  };
  if (target.layerId !== null) params.layerID = target.layerId;
  if (target.historyId !== undefined) params.historyStateID = target.historyId;
  if (scaled) params.targetSize = size;
  check();
  const result = await imaging.getPixels(params).catch((error: unknown) => {
    check();
    throw new Error(`Couldn't read pixels from “${target.name}”. Try a pixel layer or set Source to Visible. (${String(error)})`);
  });
  const native = result?.imageData;
  if (!native) throw new Error("Photoshop returned no image data.");
  try {
    check();
    const { width: w, height: h, components, componentSize, colorSpace, colorProfile } = native;
    if ((w === 0 || h === 0) && Number.isInteger(w) && Number.isInteger(h) && w >= 0 && h >= 0) {
      if (!allowEmpty) throw new Error(`“${target.name}” contains no readable pixels.`);
      return { image: { width: 1, height: 1, components: 4, data: new Uint8Array(4) }, bounds: request, profile: "" };
    }
    const level = result.level ?? 0;
    if (!Number.isInteger(level) || level < 0 || level > 18 || (!scaled && level !== 0)
        || !validBounds(result.sourceBounds)) throw new Error("Photoshop returned invalid pixel bounds.");
    const factor = 2 ** level;
    const b = result.sourceBounds;
    // Adobe reports sourceBounds in the selected cache level's coordinate system.
    const bounds = { left: b.left * factor, top: b.top * factor, right: b.right * factor, bottom: b.bottom * factor };
    const requestAtLevel = {
      left: Math.floor(request.left / factor), top: Math.floor(request.top / factor),
      right: Math.ceil(request.right / factor), bottom: Math.ceil(request.bottom / factor),
    };
    if (!validBounds(bounds) || !equalBounds(intersect(b, requestAtLevel), b)
        || !Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0
        || (scaled && (w > size.width + 1 || h > size.height + 1))
        || (!scaled && (w !== width(bounds) || h !== height(bounds)))
        || (components !== 3 && components !== 4) || (componentSize !== undefined && componentSize !== 8)
        || (colorSpace !== undefined && colorSpace !== "RGB")) {
      throw new Error("Photoshop returned unexpected RGB pixel dimensions or bounds.");
    }
    const data = await native.getData({ chunky: true });
    check();
    if (!(data instanceof Uint8Array) || data.byteLength !== w * h * components) {
      throw new Error("Photoshop returned an invalid 8-bit pixel buffer.");
    }
    return { image: { width: w, height: h, components, data }, bounds, profile: typeof colorProfile === "string" ? colorProfile : "" };
  } finally {
    native.dispose();
  }
}

/** Sample an image over the requested document rectangle. Transparent padding accounts for
 * clipped native reads. The exact-size path shares the original typed array.
 */
export function sample(read: PixelRead, bounds: Bounds, size: Size): Pixels {
  const { image, bounds: from } = read;
  if (equalBounds(from, bounds) && size.width === image.width && size.height === image.height) return image;
  const { width: w, height: h } = size;
  const c = image.components;
  const covered = equalBounds(intersect(from, bounds), bounds);
  const components = covered ? c : 4;
  const data = new Uint8Array(w * h * components);
  const sx = width(from) / image.width, sy = height(from) / image.height;
  const dx = width(bounds) / w, dy = height(bounds) / h;
  // Keep the full-resolution, same-grid path a row copy.
  if (sx === 1 && sy === 1 && dx === 1 && dy === 1 && c === components) {
    const overlap = intersect(from, bounds);
    if (validBounds(overlap)) {
      for (let y = overlap.top; y < overlap.bottom; y++) {
        const start = ((y - from.top) * image.width + overlap.left - from.left) * c;
        data.set(image.data.subarray(start, start + width(overlap) * c), ((y - bounds.top) * w + overlap.left - bounds.left) * c);
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      const yy = Math.floor((bounds.top + (y + 0.5) * dy - from.top) / sy);
      if (yy < 0 || yy >= image.height) continue;
      for (let x = 0; x < w; x++) {
        const xx = Math.floor((bounds.left + (x + 0.5) * dx - from.left) / sx);
        if (xx < 0 || xx >= image.width) continue;
        const i = (yy * image.width + xx) * c, j = (y * w + x) * components;
        data[j] = image.data[i];
        data[j + 1] = image.data[i + 1];
        data[j + 2] = image.data[i + 2];
        if (components === 4) data[j + 3] = c === 4 ? image.data[i + 3] : 255;
      }
    }
  }
  return { data, width: w, height: h, components };
}

function validId(id: number): boolean { return Number.isSafeInteger(id) && id >= 0; }

function assertWritable(docId: number, layerId: number, size: Size, at: Bounds): void {
  if (!validId(docId) || !validId(layerId) || !validBounds(at) || size.width !== width(at) || size.height !== height(at)) {
    throw new Error("Ditherkit could not verify the output layer or pixel bounds.");
  }
}

export async function putPixels(docId: number, layerId: number, image: Pixels, at: Bounds, profile: string, check: Check): Promise<void> {
  assertWritable(docId, layerId, image, at);
  const { width, height, components, data } = image;
  if (!(data instanceof Uint8Array) || (components !== 3 && components !== 4) || data.byteLength !== width * height * components) {
    throw new Error("Ditherkit produced an invalid RGB pixel buffer.");
  }
  check();
  const options = { width, height, components, chunky: true, colorSpace: "RGB" as const };
  const native = await imaging.createImageDataFromBuffer(data, profile ? { ...options, colorProfile: profile } : options);
  try {
    check();
    await imaging.putPixels({ documentID: docId, layerID: layerId, imageData: native, targetBounds: at, replace: true });
    check();
  } finally {
    native.dispose();
  }
}

export async function putMask(docId: number, layerId: number, gray: Uint8Array, at: Bounds, check: Check): Promise<void> {
  const size = { width: width(at), height: height(at) };
  assertWritable(docId, layerId, size, at);
  if (gray.byteLength !== area(at)) throw new Error("Ditherkit produced an invalid layer mask.");
  check();
  const native = await imaging.createImageDataFromBuffer(gray, {
    ...size, components: 1, chunky: false, colorSpace: "Grayscale", colorProfile: "Gray Gamma 2.2",
  });
  try {
    check();
    await imaging.putLayerMask({
      documentID: docId, layerID: layerId, imageData: native,
      targetBounds: at, kind: "user", replace: false,
    });
    check();
  } finally {
    native.dispose();
  }
}
