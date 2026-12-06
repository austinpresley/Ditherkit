import type { Pixels } from "./types.ts";

export function pixelCount({ data, width, height, components }: Pixels): number {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new RangeError("Pixel dimensions must be positive integers.");
  }
  if (components !== 3 && components !== 4) {
    throw new RangeError("Pixels must have 3 (RGB) or 4 (RGBA) components.");
  }
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) {
    throw new TypeError("Pixel data must be an 8-bit unsigned typed array.");
  }
  const count = width * height;
  const bytes = count * components;
  if (!Number.isSafeInteger(bytes) || data.length !== bytes) {
    throw new RangeError("Pixel data length must match width × height × components.");
  }
  return count;
}
