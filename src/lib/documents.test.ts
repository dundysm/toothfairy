import { describe, expect, it } from "vitest";
import { detectDocument, guessCategory, safeFilename, sizeLabel, titleFromFilename } from "./documents";

const bytes = (...xs: (number | string)[]) => new Uint8Array(xs.flatMap((x) => (typeof x === "string" ? [...new TextEncoder().encode(x)] : [x])));

describe("detecting what a file is", () => {
  it("goes by the bytes, not the name", () => {
    expect(detectDocument(bytes("%PDF-1.7\n..."), "consent.jpg")).toMatchObject({ kind: "pdf", mime: "application/pdf", previewable: "inline" });
    expect(detectDocument(bytes(0xff, 0xd8, 0xff, 0xe0), "card")?.mime).toBe("image/jpeg");
    expect(detectDocument(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), "x.png")?.mime).toBe("image/png");
    expect(detectDocument(bytes(0x49, 0x49, 0x2a, 0x00), "fax.tif")).toMatchObject({ kind: "image", previewable: "convert" });
    expect(detectDocument(bytes(0, 0, 0, 0x18, "ftypheic", 0, 0), "IMG_1.HEIC")).toMatchObject({ mime: "image/heic", previewable: "convert" });
  });

  it("needs the right extension for office files and text", () => {
    expect(detectDocument(bytes(0x50, 0x4b, 0x03, 0x04), "letter.docx")?.kind).toBe("office");
    expect(detectDocument(bytes(0x50, 0x4b, 0x03, 0x04), "archive.zip")).toBeNull();
    expect(detectDocument(bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1), "old.xls")?.mime).toBe("application/vnd.ms-excel");
    expect(detectDocument(bytes("Tooth,Depth\n3,5\n"), "perio.csv")?.mime).toBe("text/csv");
    expect(detectDocument(bytes("hello"), "notes")).toBeNull();
  });

  it("refuses anything a browser could run, and binaries", () => {
    expect(detectDocument(bytes("<!DOCTYPE html><script>alert(1)</script>"), "report.txt")).toBeNull();
    expect(detectDocument(bytes('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'), "logo.txt")).toBeNull();
    expect(detectDocument(bytes("MZ", 0x90, 0), "invoice.pdf")).toBeNull(); // Windows executable
    expect(detectDocument(bytes("abc", 0, "def"), "notes.txt")).toBeNull();
  });
});

describe("labels", () => {
  it("makes titles, safe names and sizes", () => {
    expect(titleFromFilename("scan_0042.pdf")).toBe("scan 0042");
    expect(safeFilename('bad"name\r\n.pdf')).toBe("bad_name_.pdf");
    expect(sizeLabel(1_300_000)).toBe("1.2 MB");
    expect(sizeLabel(300)).toBe("1 KB");
    expect(guessCategory("Signed consent - extraction.pdf")).toBe("consent");
    expect(guessCategory("Delta EOB 11-02.pdf")).toBe("eob");
    expect(guessCategory("IMG_2231.jpg")).toBe("other");
  });
});
