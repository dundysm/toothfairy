import sharp from "sharp";

/*
 * Demo documents for the seed: small but real one-page PDFs (Helvetica text)
 * and an insurance card image, so the document viewer has something to show.
 */

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

/** A one-page Letter PDF: a bold title, then lines of text. */
export function demoPdf(title: string, lines: string[]): Uint8Array {
  const content = [
    "BT /F2 16 Tf 72 720 Td",
    `(${esc(title)}) Tj`,
    "/F1 11 Tf 0 -28 Td 15 TL",
    ...lines.map((l) => `(${esc(l)}) '`),
    "ET",
  ].join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

/** The front of an insurance card, as a phone photo would arrive (JPEG). */
export async function demoInsuranceCard(o: { carrier: string; member: string; memberId: string; group: string }): Promise<Uint8Array> {
  const x = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1012" height="638">
    <rect width="1012" height="638" rx="36" fill="#1f4e8c"/>
    <rect x="0" y="470" width="1012" height="168" fill="#163a69"/>
    <text x="56" y="110" font-family="Arial" font-size="54" font-weight="bold" fill="#fff">${x(o.carrier)}</text>
    <text x="56" y="160" font-family="Arial" font-size="28" fill="#cfe0f7">Dental PPO</text>
    <text x="56" y="270" font-family="Arial" font-size="26" fill="#cfe0f7">Member</text>
    <text x="56" y="312" font-family="Arial" font-size="38" fill="#fff">${x(o.member)}</text>
    <text x="56" y="390" font-family="Arial" font-size="26" fill="#cfe0f7">Member ID</text>
    <text x="56" y="432" font-family="Arial" font-size="38" fill="#fff">${x(o.memberId)}</text>
    <text x="560" y="390" font-family="Arial" font-size="26" fill="#cfe0f7">Group</text>
    <text x="560" y="432" font-family="Arial" font-size="38" fill="#fff">${x(o.group)}</text>
    <text x="56" y="560" font-family="Arial" font-size="24" fill="#cfe0f7">Dentists: verify eligibility online or call the number on the back.</text>
  </svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer());
}
