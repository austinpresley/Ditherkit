import type { Pixels } from "./types.ts";
import { pixelCount } from "./pixel-shape.ts";

// Minimal PNG encoder using uncompressed (stored) deflate blocks. Used for the panel preview,
// where JPEG would smear the dither pattern, and for the Node sample renderer.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function encodePng({ data, width, height, components }: Pixels): Uint8Array {
  pixelCount({ data, width, height, components });
  const hasAlpha = components === 4;
  const rowBytes = width * components;
  const rawLength = data.length + height; // One filter byte per row
  const blockSize = 65535;
  const blocks = Math.ceil(rawLength / blockSize);
  const zlibLen = 2 + rawLength + blocks * 5 + 4;
  if (zlibLen > 0x7fffffff) throw new RangeError("Image exceeds the PNG encoder's IDAT size limit.");
  const chunks: [string, number][] = [
    ["IHDR", 13],
    ["IDAT", zlibLen],
    ["IEND", 0],
  ];
  const total = 8 + chunks.reduce((n, [, len]) => n + 12 + len, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let p = 8;

  const begin = (type: string, len: number): number => {
    view.setUint32(p, len);
    for (let i = 0; i < 4; i++) out[p + 4 + i] = type.charCodeAt(i);
    p += 8;
    return p - 4; // CRC covers type + data
  };
  const end = (crcStart: number): void => {
    view.setUint32(p, crc32(out, crcStart, p));
    p += 4;
  };

  let c = begin("IHDR", 13);
  view.setUint32(p, width); view.setUint32(p + 4, height);
  out[p + 8] = 8; out[p + 9] = hasAlpha ? 6 : 2; out[p + 10] = 0; out[p + 11] = 0; out[p + 12] = 0;
  p += 13;
  end(c);

  c = begin("IDAT", zlibLen);
  out[p++] = 0x78; out[p++] = 0x01;
  let a = 1, b = 0;
  let source = 0;
  let rowRemaining = 0;
  for (let blk = 0; blk < blocks; blk++) {
    const len = Math.min(blockSize, rawLength - blk * blockSize);
    out[p++] = blk === blocks - 1 ? 1 : 0;
    out[p++] = len & 0xff; out[p++] = len >>> 8;
    out[p++] = ~len & 0xff; out[p++] = (~len >>> 8) & 0xff;

    const blockEnd = p + len;
    while (p < blockEnd) {
      if (rowRemaining === 0) {
        out[p++] = 0; // PNG filter: none
        b += a;
        rowRemaining = rowBytes;
      }
      const count = Math.min(rowRemaining, blockEnd - p);
      const end = p + count;
      out.set(data.subarray(source, source + count), p);
      for (; p < end; p++) {
        a += out[p]!;
        b += a;
      }
      source += count;
      rowRemaining -= count;
    }
    // A stored block has at most 65,535 bytes, so both sums stay exact until reduced.
    a %= 65521;
    b %= 65521;
  }
  view.setUint32(p, ((b << 16) | a) >>> 0);
  p += 4;
  end(c);

  c = begin("IEND", 0);
  end(c);
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes: Uint8Array, prefix: string): string {
  // Encode a multiple of three bytes per chunk so only the final chunk needs padding.
  const chunk = new Uint8Array(16 * 1024);
  const inputSize = chunk.length / 4 * 3;
  const parts = [prefix];
  const decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;
  for (let start = 0; start < bytes.length; start += inputSize) {
    const end = Math.min(start + inputSize, bytes.length);
    let i = start, out = 0;
    for (; i + 2 < end; i += 3) {
      const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
      chunk[out++] = B64.charCodeAt(n >>> 18);
      chunk[out++] = B64.charCodeAt((n >>> 12) & 63);
      chunk[out++] = B64.charCodeAt((n >>> 6) & 63);
      chunk[out++] = B64.charCodeAt(n & 63);
    }
    if (i < end) {
      const pair = i + 1 < end;
      const n = (bytes[i]! << 16) | (pair ? bytes[i + 1]! << 8 : 0);
      chunk[out++] = B64.charCodeAt(n >>> 18);
      chunk[out++] = B64.charCodeAt((n >>> 12) & 63);
      chunk[out++] = pair ? B64.charCodeAt((n >>> 6) & 63) : 61;
      chunk[out++] = 61;
    }
    const encoded = chunk.subarray(0, out);
    parts.push(decoder ? decoder.decode(encoded) : String.fromCharCode(...encoded));
  }
  return parts.join("");
}

export function base64(bytes: Uint8Array): string {
  return encodeBase64(bytes, "");
}

export function pngDataUrl(image: Pixels): string {
  return encodeBase64(encodePng(image), "data:image/png;base64,");
}

