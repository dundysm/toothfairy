/*
 * Minimal DICOM reader for dental images. Pure (no Node APIs beyond
 * Uint8Array / DataView).
 *
 * Supported transfer syntaxes:
 *   1.2.840.10008.1.2      implicit VR little endian (uncompressed)
 *   1.2.840.10008.1.2.1    explicit VR little endian (uncompressed)
 *   1.2.840.10008.1.2.4.50 JPEG baseline (8-bit), single frame
 * Anything else (JPEG lossless, JPEG 2000, RLE, big endian) is reported as
 * unsupported with a clear message rather than drawn wrong. Most sensor
 * software can export uncompressed DICOM, TIFF or PNG.
 */

export const TS = {
  implicitLE: "1.2.840.10008.1.2",
  explicitLE: "1.2.840.10008.1.2.1",
  jpegBaseline: "1.2.840.10008.1.2.4.50",
} as const;

const TS_NAMES: Record<string, string> = {
  "1.2.840.10008.1.2.2": "explicit VR big endian",
  "1.2.840.10008.1.2.4.51": "JPEG extended",
  "1.2.840.10008.1.2.4.57": "JPEG lossless",
  "1.2.840.10008.1.2.4.70": "JPEG lossless",
  "1.2.840.10008.1.2.4.80": "JPEG-LS lossless",
  "1.2.840.10008.1.2.4.81": "JPEG-LS",
  "1.2.840.10008.1.2.4.90": "JPEG 2000 lossless",
  "1.2.840.10008.1.2.4.91": "JPEG 2000",
  "1.2.840.10008.1.2.5": "RLE",
  "1.2.840.10008.1.2.1.99": "deflated",
};

export class DicomError extends Error {}

export type DicomImage = {
  transferSyntax: string;
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number;
  pixelRepresentation: number; // 0 unsigned, 1 signed
  photometric: string; // MONOCHROME1 | MONOCHROME2 | RGB ...
  samplesPerPixel: number;
  frames: number;
  windowCenter: number | null;
  windowWidth: number | null;
  rescaleSlope: number;
  rescaleIntercept: number;
  pixelSpacingMm: number | null; // row spacing, mm per pixel
  meta: Record<string, string>; // patient / study fields worth keeping
  /** Uncompressed pixel bytes, or the JPEG stream for JPEG baseline. */
  pixels: Uint8Array;
  encapsulated: boolean;
};

const LONG_VR = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "UC", "UN", "UR", "UT", "SV", "UV"]);

// VRs we need when the file doesn't say (implicit VR)
const IMPLICIT_VR: Record<string, string> = {
  "00280010": "US",
  "00280011": "US",
  "00280100": "US",
  "00280101": "US",
  "00280103": "US",
  "00280002": "US",
  "00280004": "CS",
  "00280008": "IS",
  "00280030": "DS",
  "00181164": "DS",
  "00281050": "DS",
  "00281051": "DS",
  "00281052": "DS",
  "00281053": "DS",
  "00100010": "PN",
  "00100020": "LO",
  "00100030": "DA",
  "00080020": "DA",
  "00080060": "CS",
  "00080070": "LO",
  "00081090": "LO",
  "00200062": "CS",
  "00082218": "SQ",
};

const META_TAGS: Record<string, string> = {
  "00100010": "patientName",
  "00100020": "patientId",
  "00100030": "birthDate",
  "00080020": "studyDate",
  "00080060": "modality",
  "00080070": "manufacturer",
  "00081090": "model",
};

const tagKey = (g: number, e: number) => g.toString(16).padStart(4, "0") + e.toString(16).padStart(4, "0");

export function isDicom(bytes: Uint8Array) {
  return bytes.length > 132 && bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d; // "DICM"
}

export function parseDicom(bytes: Uint8Array): DicomImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = isDicom(bytes) ? 132 : 0;
  const ascii = (off: number, len: number) => {
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[off + i]);
    return s.replace(/[\0\s]+$/, "").trim();
  };
  const values = new Map<string, { vr: string; off: number; len: number }>();
  let transferSyntax: string = TS.implicitLE;
  let pixel: { off: number; len: number; encapsulated: boolean } | null = null;

  const need = (n: number) => {
    if (pos + n > bytes.length) throw new DicomError("The DICOM file is cut short");
  };

  // skip an undefined-length sequence or item list, returning the position after its delimiter
  const skipUndefined = (explicit: boolean): void => {
    for (;;) {
      need(8);
      const g = view.getUint16(pos, true);
      const e = view.getUint16(pos + 2, true);
      const len = view.getUint32(pos + 4, true);
      pos += 8;
      if (g === 0xfffe && e === 0xe0dd) return; // sequence delimiter
      if (g === 0xfffe && e === 0xe000) {
        if (len === 0xffffffff) skipItem(explicit);
        else pos += len;
        continue;
      }
      throw new DicomError("Unexpected data inside a DICOM sequence");
    }
  };
  const skipItem = (explicit: boolean) => {
    for (;;) {
      need(8);
      const g = view.getUint16(pos, true);
      const e = view.getUint16(pos + 2, true);
      if (g === 0xfffe && e === 0xe00d) {
        pos += 8;
        return;
      }
      readElement(explicit, true);
    }
  };

  const readElement = (explicit: boolean, nested = false) => {
    need(8);
    const g = view.getUint16(pos, true);
    const e = view.getUint16(pos + 2, true);
    const key = tagKey(g, e);
    let vr: string;
    let len: number;
    const isMeta = g === 0x0002;
    if (explicit || isMeta) {
      vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
      if (LONG_VR.has(vr)) {
        need(12);
        len = view.getUint32(pos + 8, true);
        pos += 12;
      } else {
        len = view.getUint16(pos + 6, true);
        pos += 8;
      }
    } else {
      vr = IMPLICIT_VR[key] ?? (key === "7fe00010" ? "OW" : "UN");
      len = view.getUint32(pos + 4, true);
      pos += 8;
    }
    if (key === "7fe00010" && !nested) {
      if (len === 0xffffffff) {
        const start = pos;
        skipUndefined(explicit);
        pixel = { off: start, len: pos - start, encapsulated: true };
      } else {
        need(len);
        pixel = { off: pos, len, encapsulated: false };
        pos += len;
      }
      return;
    }
    if (len === 0xffffffff) {
      skipUndefined(explicit);
      return;
    }
    need(len);
    if (!nested) values.set(key, { vr, off: pos, len });
    if (key === "00020010") transferSyntax = ascii(pos, len);
    pos += len;
  };

  // group 0002 is always explicit little endian; the rest follows the transfer syntax
  while (pos + 8 <= bytes.length && view.getUint16(pos, true) === 0x0002) readElement(true);
  if (TS_NAMES[transferSyntax]) throw new DicomError(`This DICOM file is compressed as ${TS_NAMES[transferSyntax]}, which Toothfairy can't read yet. Export it from the imaging software as uncompressed DICOM, TIFF or PNG.`);
  if (![TS.implicitLE, TS.explicitLE, TS.jpegBaseline].includes(transferSyntax as never)) throw new DicomError(`Unknown DICOM transfer syntax ${transferSyntax}`);
  const explicit = transferSyntax !== TS.implicitLE;
  while (pos + 8 <= bytes.length && !pixel) readElement(explicit);
  if (!pixel) throw new DicomError("This DICOM file has no image in it");
  const px: { off: number; len: number; encapsulated: boolean } = pixel;

  const us = (k: string) => {
    const v = values.get(k);
    return v && v.len >= 2 ? view.getUint16(v.off, true) : null;
  };
  const str = (k: string) => {
    const v = values.get(k);
    return v ? ascii(v.off, v.len) : null;
  };
  const num = (k: string) => {
    const s = str(k);
    if (!s) return null;
    const n = Number(s.split("\\")[0]);
    return Number.isFinite(n) ? n : null;
  };

  const rows = us("00280010");
  const columns = us("00280011");
  if (!rows || !columns) throw new DicomError("This DICOM file doesn't say how big the image is");
  const meta: Record<string, string> = {};
  for (const [k, name] of Object.entries(META_TAGS)) {
    const v = str(k);
    if (v) meta[name] = name === "patientName" ? v.replace(/\^+/g, " ").trim() : v;
  }

  let pixels: Uint8Array;
  if (px.encapsulated) {
    // items: basic offset table, then fragments; one frame = all fragments joined
    const frags: Uint8Array[] = [];
    let p = px.off;
    let first = true;
    while (p + 8 <= px.off + px.len) {
      const g = view.getUint16(p, true);
      const e = view.getUint16(p + 2, true);
      const len = view.getUint32(p + 4, true);
      p += 8;
      if (g === 0xfffe && e === 0xe0dd) break;
      if (!first) frags.push(bytes.subarray(p, p + len));
      first = false;
      p += len;
    }
    const total = frags.reduce((a, f) => a + f.length, 0);
    pixels = new Uint8Array(total);
    let o = 0;
    for (const f of frags) {
      pixels.set(f, o);
      o += f.length;
    }
  } else pixels = bytes.subarray(px.off, px.off + px.len);

  const spacing = num("00280030") ?? num("00181164");
  return {
    transferSyntax,
    rows,
    columns,
    bitsAllocated: us("00280100") ?? 16,
    bitsStored: us("00280101") ?? us("00280100") ?? 16,
    pixelRepresentation: us("00280103") ?? 0,
    photometric: str("00280004") ?? "MONOCHROME2",
    samplesPerPixel: us("00280002") ?? 1,
    frames: num("00280008") ?? 1,
    windowCenter: num("00281050"),
    windowWidth: num("00281051"),
    rescaleSlope: num("00281053") ?? 1,
    rescaleIntercept: num("00281052") ?? 0,
    pixelSpacingMm: spacing && spacing > 0 ? spacing : null,
    meta,
    pixels,
    encapsulated: px.encapsulated,
  };
}

/**
 * Uncompressed grayscale pixels -> 8-bit display values, using the file's
 * window (or the data's own range), rescale and MONOCHROME1 inversion.
 */
export function toGray8(img: DicomImage): Uint8Array {
  if (img.encapsulated) throw new DicomError("Compressed pixel data has to be decoded first");
  if (img.samplesPerPixel !== 1) throw new DicomError("Color DICOM images aren't supported yet");
  const n = img.rows * img.columns;
  const out = new Uint8Array(n);
  const vals = new Float64Array(n);
  const view = new DataView(img.pixels.buffer, img.pixels.byteOffset, img.pixels.byteLength);
  const bytesPer = img.bitsAllocated / 8;
  if (img.pixels.length < n * bytesPer) throw new DicomError("The image data is shorter than its size says");
  const mask = img.bitsStored < 32 ? (1 << img.bitsStored) - 1 : 0xffffffff;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    let v: number;
    if (bytesPer === 1) v = img.pixels[i];
    else if (img.pixelRepresentation === 1) {
      v = view.getInt16(i * 2, true);
      if (img.bitsStored < 16) {
        const shift = 32 - img.bitsStored;
        v = ((v & mask) << shift) >> shift;
      }
    } else v = view.getUint16(i * 2, true) & mask;
    v = v * img.rescaleSlope + img.rescaleIntercept;
    vals[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  let lo: number;
  let hi: number;
  if (img.windowCenter != null && img.windowWidth != null && img.windowWidth > 1) {
    lo = img.windowCenter - img.windowWidth / 2;
    hi = img.windowCenter + img.windowWidth / 2;
  } else {
    lo = min;
    hi = max;
  }
  const range = hi - lo || 1;
  const invert = img.photometric === "MONOCHROME1";
  for (let i = 0; i < n; i++) {
    let g = Math.round(((vals[i] - lo) / range) * 255);
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    out[i] = invert ? 255 - g : g;
  }
  return out;
}
