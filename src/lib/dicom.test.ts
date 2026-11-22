import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { DicomError, isDicom, parseDicom, toGray8, TS } from "./dicom";
import { MOUNT_TEMPLATES } from "./mounts";

/** Build a small DICOM file element by element (little endian). */
class Writer {
  parts: number[] = [];
  constructor(private explicit: boolean) {}
  u16(n: number) {
    this.parts.push(n & 0xff, (n >> 8) & 0xff);
  }
  u32(n: number) {
    this.parts.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff);
  }
  raw(b: ArrayLike<number>) {
    for (let i = 0; i < b.length; i++) this.parts.push(b[i]);
  }
  el(g: number, e: number, vr: string, value: Uint8Array, forceExplicit = false) {
    let v = value;
    if (v.length % 2) v = Uint8Array.from([...v, vr === "UI" ? 0 : 0x20]);
    this.u16(g);
    this.u16(e);
    if (this.explicit || forceExplicit) {
      this.raw([vr.charCodeAt(0), vr.charCodeAt(1)]);
      if (["OB", "OW", "SQ", "UN", "UT"].includes(vr)) {
        this.u16(0);
        this.u32(v.length);
      } else this.u16(v.length);
    } else this.u32(v.length);
    this.raw(v);
  }
  str(g: number, e: number, vr: string, s: string, forceExplicit = false) {
    this.el(g, e, vr, new TextEncoder().encode(s), forceExplicit);
  }
  us(g: number, e: number, n: number) {
    this.el(g, e, "US", Uint8Array.from([n & 0xff, n >> 8]));
  }
  bytes() {
    return Uint8Array.from(this.parts);
  }
}

function build(opts: { ts: string; explicit: boolean; pixels: Uint8Array; encapsulated?: boolean; photometric?: string; bitsStored?: number; window?: [number, number]; withSequence?: boolean }) {
  const w = new Writer(opts.explicit);
  w.raw(new Uint8Array(128));
  w.raw([0x44, 0x49, 0x43, 0x4d]);
  w.str(0x0002, 0x0010, "UI", opts.ts, true);
  w.str(0x0008, 0x0020, "DA", "20261115");
  w.str(0x0008, 0x0060, "CS", "IO");
  if (opts.withSequence) {
    // an undefined-length sequence with an undefined-length item, which the reader must skip
    w.u16(0x0008);
    w.u16(0x2218);
    if (opts.explicit) {
      w.raw([0x53, 0x51]);
      w.u16(0);
    }
    w.u32(0xffffffff);
    w.u16(0xfffe);
    w.u16(0xe000);
    w.u32(0xffffffff);
    w.str(0x0008, 0x0100, "SH", "T-D1");
    w.u16(0xfffe);
    w.u16(0xe00d);
    w.u32(0);
    w.u16(0xfffe);
    w.u16(0xe0dd);
    w.u32(0);
  }
  w.str(0x0010, 0x0010, "PN", "Hale^Robert");
  w.str(0x0010, 0x0020, "LO", "DX5001");
  w.us(0x0028, 0x0002, 1);
  w.str(0x0028, 0x0004, "CS", opts.photometric ?? "MONOCHROME2");
  w.us(0x0028, 0x0010, 2); // rows
  w.us(0x0028, 0x0011, 3); // columns
  w.str(0x0028, 0x0030, "DS", "0.025\\0.025");
  w.us(0x0028, 0x0100, opts.encapsulated ? 8 : 16);
  w.us(0x0028, 0x0101, opts.bitsStored ?? (opts.encapsulated ? 8 : 16));
  w.us(0x0028, 0x0103, 0);
  if (opts.window) {
    w.str(0x0028, 0x1050, "DS", String(opts.window[0]));
    w.str(0x0028, 0x1051, "DS", String(opts.window[1]));
  }
  if (opts.encapsulated) {
    w.u16(0x7fe0);
    w.u16(0x0010);
    w.raw([0x4f, 0x42]);
    w.u16(0);
    w.u32(0xffffffff);
    w.u16(0xfffe);
    w.u16(0xe000);
    w.u32(0); // empty basic offset table
    const frag = opts.pixels.length % 2 ? Uint8Array.from([...opts.pixels, 0]) : opts.pixels;
    w.u16(0xfffe);
    w.u16(0xe000);
    w.u32(frag.length);
    w.raw(frag);
    w.u16(0xfffe);
    w.u16(0xe0dd);
    w.u32(0);
  } else w.el(0x7fe0, 0x0010, "OW", opts.pixels);
  return w.bytes();
}

const px16 = (vals: number[]) => {
  const b = new Uint8Array(vals.length * 2);
  vals.forEach((v, i) => {
    b[i * 2] = v & 0xff;
    b[i * 2 + 1] = v >> 8;
  });
  return b;
};

describe("DICOM reader", () => {
  it("reads explicit VR little endian, skipping nested sequences", () => {
    const file = build({ ts: TS.explicitLE, explicit: true, pixels: px16([0, 1000, 2000, 3000, 4000, 4095]), bitsStored: 12, withSequence: true });
    expect(isDicom(file)).toBe(true);
    const d = parseDicom(file);
    expect([d.rows, d.columns, d.bitsAllocated, d.bitsStored]).toEqual([2, 3, 16, 12]);
    expect(d.pixelSpacingMm).toBe(0.025);
    expect(d.meta).toMatchObject({ patientName: "Hale Robert", patientId: "DX5001", studyDate: "20261115", modality: "IO" });
    expect([...toGray8(d)]).toEqual([0, 62, 125, 187, 249, 255]);
  });

  it("reads implicit VR, applies the window and MONOCHROME1 inversion", () => {
    const file = build({ ts: TS.implicitLE, explicit: false, pixels: px16([0, 100, 200, 300, 400, 500]), window: [250, 200], photometric: "MONOCHROME1", withSequence: true });
    const d = parseDicom(file);
    // window 150..350; MONOCHROME1 means bright = low values
    expect([...toGray8(d)]).toEqual([255, 255, 191, 64, 0, 0]);
  });

  it("pulls the JPEG out of JPEG-baseline DICOM", async () => {
    const jpeg = await sharp({ create: { width: 3, height: 2, channels: 3, background: { r: 128, g: 128, b: 128 } } }).jpeg().toBuffer();
    const d = parseDicom(build({ ts: TS.jpegBaseline, explicit: true, pixels: new Uint8Array(jpeg), encapsulated: true }));
    expect(d.encapsulated).toBe(true);
    const meta = await sharp(Buffer.from(d.pixels)).metadata();
    expect([meta.width, meta.height]).toEqual([3, 2]);
  });

  it("refuses compressed formats it can't draw, with a useful message", () => {
    const file = build({ ts: "1.2.840.10008.1.2.4.70", explicit: true, pixels: new Uint8Array(4), encapsulated: true });
    expect(() => parseDicom(file)).toThrow(DicomError);
    expect(() => parseDicom(file)).toThrow(/JPEG lossless.*uncompressed DICOM, TIFF or PNG/);
    expect(() => parseDicom(new Uint8Array(200))).toThrow(DicomError);
  });
});

describe("mount templates", () => {
  it("the full-mouth series covers every permanent tooth on periapicals, with 4 bitewings", () => {
    const fmx = MOUNT_TEMPLATES.fmx18;
    expect(fmx.slots).toHaveLength(18);
    const pa = new Set(fmx.slots.filter((s) => s.kind === "periapical").flatMap((s) => s.teeth));
    expect(pa.size).toBe(32);
    expect(fmx.slots.filter((s) => s.kind === "bitewing")).toHaveLength(4);
    expect(new Set(fmx.slots.map((s) => s.key)).size).toBe(18);
  });
});
