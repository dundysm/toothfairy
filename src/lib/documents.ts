/*
 * Patient documents: what a file really is (from its bytes, not its name),
 * which files are allowed, and how they're labelled. Pure.
 *
 * Allowed: PDF, common images, plain text / CSV, Word and Excel. Refused:
 * anything that can run script when opened in a browser (HTML, SVG, XML)
 * and executables, whatever the file name says.
 */

export const MAX_DOC_BYTES = 25 * 1024 * 1024;

export const DOC_CATEGORIES = {
  consent: "Consent form",
  id: "Photo ID",
  insurance_card: "Insurance card",
  eob: "EOB / insurance letter",
  claim_attachment: "Claim attachment",
  referral_report: "Specialist report",
  outside_records: "Outside records / x-ray report",
  medical: "Medical clearance / physician letter",
  lab: "Lab prescription / invoice",
  financial: "Financial agreement",
  correspondence: "Letter / correspondence",
  other: "Other",
} as const;
export type DocCategory = keyof typeof DOC_CATEGORIES;

export type DocKind = "pdf" | "image" | "text" | "office";
export type Detected = { kind: DocKind; mime: string; ext: string; previewable: "inline" | "convert" | "none" };

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const extOf = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "").toLowerCase();

/** What the file is, from its first bytes (and, for zip/OLE office files and text, its extension). Null = not allowed. */
export function detectDocument(bytes: Uint8Array, filename: string): Detected | null {
  const ext = extOf(filename);
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { kind: "pdf", mime: "application/pdf", ext: "pdf", previewable: "inline" }; // %PDF-
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: "image", mime: "image/jpeg", ext: "jpg", previewable: "inline" };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "image", mime: "image/png", ext: "png", previewable: "inline" };
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return { kind: "image", mime: "image/gif", ext: "gif", previewable: "inline" };
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return { kind: "image", mime: "image/webp", ext: "webp", previewable: "inline" };
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return { kind: "image", mime: "image/tiff", ext: "tif", previewable: "convert" }; // fax scans
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4) && /^(heic|heix|mif1|msf1|heis|hevc)$/.test(String.fromCharCode(...bytes.slice(8, 12)))) return { kind: "image", mime: "image/heic", ext: "heic", previewable: "convert" }; // phone photos
  // Office: zip (docx/xlsx) or OLE (doc/xls) containers; the extension says which
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    if (ext === "docx") return { kind: "office", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext, previewable: "none" };
    if (ext === "xlsx") return { kind: "office", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext, previewable: "none" };
    return null;
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    if (ext === "doc") return { kind: "office", mime: "application/msword", ext, previewable: "none" };
    if (ext === "xls") return { kind: "office", mime: "application/vnd.ms-excel", ext, previewable: "none" };
    return null;
  }
  if ((ext === "txt" || ext === "csv") && looksLikeText(bytes)) return { kind: "text", mime: ext === "csv" ? "text/csv" : "text/plain", ext, previewable: "none" };
  return null;
}

/** UTF-8 without NULs, and not markup a browser would run. */
function looksLikeText(b: Uint8Array) {
  if (b.includes(0)) return false;
  let s: string;
  try {
    s = new TextDecoder("utf-8", { fatal: true }).decode(b.slice(0, 64 * 1024));
  } catch {
    return false;
  }
  return !/^\s*<(!doctype|html|svg|\?xml|script)/i.test(s);
}

/** A title from the file name: "scan_0042.pdf" → "scan 0042". */
export function titleFromFilename(name: string) {
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return (base || "Document").slice(0, 120);
}

/** A file name safe for a Content-Disposition header. */
export function safeFilename(name: string) {
  return name.replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "document";
}

/** "1.2 MB", "340 KB". */
export function sizeLabel(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Category a file probably belongs in, from its name. */
export function guessCategory(filename: string): DocCategory {
  const n = filename.toLowerCase();
  if (/consent|informed/.test(n)) return "consent";
  if (/\beob\b|explanation of benefit|remit/.test(n)) return "eob";
  if (/insurance|ins.?card/.test(n)) return "insurance_card";
  if (/licen[cs]e|passport|\bid\b|driver/.test(n)) return "id";
  if (/referral|report|endo|perio|surg/.test(n)) return "referral_report";
  if (/clearance|physician|cardiolog|medical/.test(n)) return "medical";
  return "other";
}
