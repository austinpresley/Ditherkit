import type { RGB } from "./types.ts";
import { toHex } from "./palettes.ts";

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/** GIMP / Inkscape palette: "GIMP Palette" header, then "R G B name" lines. */
export function parseGpl(text: string): RGB[] {
  const out: RGB[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\b/);
    if (m) out.push([clamp(Number(m[1])), clamp(Number(m[2])), clamp(Number(m[3]))]);
  }
  return out;
}

export function toGpl(name: string, colors: RGB[]): string {
  const lines = ["GIMP Palette", `Name: ${name}`, "Columns: 8", "#"];
  for (const c of colors) lines.push(`${String(c[0]).padStart(3)} ${String(c[1]).padStart(3)} ${String(c[2]).padStart(3)}\t${toHex(c)}`);
  return lines.join("\n") + "\n";
}

function cmykToRgb(c: number, m: number, y: number, k: number): RGB {
  return [clamp(255 * (1 - c) * (1 - k)), clamp(255 * (1 - m) * (1 - k)), clamp(255 * (1 - y) * (1 - k))];
}

function labToRgb(L: number, a: number, b: number): RGB {
  let y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
  const f = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  x = 0.95047 * f(x); y = f(y); z = 1.08883 * f(z);
  const lin: [number, number, number] = [x * 3.2406 + y * -1.5372 + z * -0.4986, x * -0.9689 + y * 1.8758 + z * 0.0415, x * 0.0557 + y * -0.204 + z * 1.057];
  return lin.map((v) => clamp(255 * (v > 0.0031308 ? 1.055 * v ** (1 / 2.4) - 0.055 : 12.92 * v))) as RGB;
}

/** Adobe Swatch Exchange (.ase): RGB, CMYK, LAB and gray entries; groups are flattened. */
export function parseAse(buf: ArrayBuffer): RGB[] {
  const v = new DataView(buf);
  if (v.byteLength < 12 || v.getUint32(0) !== 0x41534546) throw new Error("Not an Adobe Swatch Exchange file.");
  const blocks = v.getUint32(8);
  const out: RGB[] = [];
  let p = 12;
  if (blocks > Math.floor((v.byteLength - p) / 6)) throw new Error("Truncated ASE block headers.");
  for (let b = 0; b < blocks; b++) {
    if (p + 6 > v.byteLength) throw new Error("Truncated ASE block header.");
    const type = v.getUint16(p);
    const len = v.getUint32(p + 2);
    const start = p + 6;
    const end = start + len;
    if (end > v.byteLength) throw new Error("Truncated ASE block.");
    p = end;
    if (type !== 0x0001) continue;

    if (start + 2 > end) throw new Error("Truncated ASE swatch name length.");
    const nameLen = v.getUint16(start);
    const q = start + 2 + nameLen * 2;
    if (q + 6 > end) throw new Error("Truncated ASE swatch name or model.");
    const model = String.fromCharCode(v.getUint8(q), v.getUint8(q + 1), v.getUint8(q + 2), v.getUint8(q + 3)).trim();
    const channels = model === "RGB" || model === "LAB" ? 3 : model === "CMYK" ? 4 : model === "Gray" ? 1 : 0;
    if (q + 4 + channels * 4 + 2 > end) throw new Error("Truncated ASE swatch values.");
    const f = (i: number) => {
      const value = v.getFloat32(q + 4 + i * 4);
      if (!Number.isFinite(value)) throw new Error("Non-finite ASE swatch value.");
      return value;
    };
    if (model === "RGB") out.push([clamp(f(0) * 255), clamp(f(1) * 255), clamp(f(2) * 255)]);
    else if (model === "CMYK") out.push(cmykToRgb(f(0), f(1), f(2), f(3)));
    else if (model === "LAB") out.push(labToRgb(f(0) * 100, f(1), f(2)));
    else if (model === "Gray") { const g = clamp(f(0) * 255); out.push([g, g, g]); }
  }
  return out;
}

/** Photoshop color swatches (.aco), version 1 or 2: RGB, CMYK, Lab and grayscale entries. */
export function parseAco(buf: ArrayBuffer): RGB[] {
  const v = new DataView(buf);
  const read = (offset: number, expectedVersion?: 2) => {
    if (offset + 4 > v.byteLength) throw new Error("Truncated ACO section header.");
    const version = v.getUint16(offset);
    if ((version !== 1 && version !== 2) || (expectedVersion && version !== expectedVersion)) {
      throw new Error("Unsupported ACO section version.");
    }
    const count = v.getUint16(offset + 2);
    let p = offset + 4;
    const recordMin = version === 2 ? 14 : 10;
    if (p + count * recordMin > v.byteLength) throw new Error("Truncated ACO swatches.");
    const out: RGB[] = [];
    for (let i = 0; i < count; i++) {
      if (p + recordMin > v.byteLength) throw new Error("Truncated ACO swatch.");
      const space = v.getUint16(p);
      const w0 = v.getUint16(p + 2), w1 = v.getUint16(p + 4);
      const w2 = v.getUint16(p + 6), w3 = v.getUint16(p + 8);
      if (space === 0) out.push([w0 >> 8, w1 >> 8, w2 >> 8]);
      else if (space === 2) out.push(cmykToRgb(1 - w0 / 65535, 1 - w1 / 65535, 1 - w2 / 65535, 1 - w3 / 65535));
      else if (space === 7) out.push(labToRgb(w0 / 100, v.getInt16(p + 4) / 100, v.getInt16(p + 6) / 100));
      else if (space === 8) { const g = clamp(255 - w0 / 10000 * 255); out.push([g, g, g]); }
      p += 10;
      if (version === 2) {
        const len = v.getUint32(p);
        p += 4 + len * 2;
        if (p > v.byteLength) throw new Error("Truncated ACO swatch name.");
      }
    }
    return { colors: out, end: p, version };
  };
  const first = read(0);
  const last = first.version === 1 && first.end < v.byteLength ? read(first.end, 2) : first;
  if (last.end !== v.byteLength) throw new Error("Unexpected data after ACO swatches.");
  return last.colors;
}

/** Picks a parser from the file name. */
export function parsePaletteFile(name: string, data: ArrayBuffer | string): RGB[] {
  const ext = name.toLowerCase().split(".").pop();
  if (ext === "gpl" || ext === "txt") return parseGpl(typeof data === "string" ? data : new TextDecoder().decode(data));
  if (typeof data === "string") throw new Error(`Expected binary data for .${ext} files.`);
  if (ext === "ase") return parseAse(data);
  if (ext === "aco") return parseAco(data);
  throw new Error(`Ditherkit can't read .${ext} palettes. Use .ase, .aco or .gpl.`);
}
