import sharp from "sharp";

/*
 * Synthetic radiograph-style images for the demo practice. Drawn shapes, not
 * real X-rays: teeth with enamel, dentin, pulp and roots set in trabecular
 * bone, a few bright restorations, film grain. Dev seed only.
 */

const kindOf = (n: number) => {
  const p = n <= 16 ? n : 33 - n; // mirror lower onto upper numbering
  const q = p <= 8 ? p : 17 - p; // 1..8 from the back
  return q <= 3 ? "molar" : q <= 5 ? "premolar" : q === 6 ? "canine" : "incisor";
};

function rand(seed: number) {
  let x = seed;
  return () => (x = (x * 9301 + 49297) % 233280) / 233280;
}

/**
 * One tooth of width w centred at cx. The biting edge is at biteY; roots grow
 * away from it (up for upper teeth, which sit at the bottom of their film).
 */
function tooth(n: number, upper: boolean, cx: number, biteY: number, w: number, len: number, r: () => number, restore: boolean) {
  const k = kindOf(n);
  const d = upper ? -1 : 1;
  const crownH = len * (k === "molar" ? 0.3 : k === "incisor" ? 0.34 : 0.32);
  const rootLen = len - crownH;
  const y0 = biteY;
  const yc = biteY + d * crownH; // CEJ
  const neck = w * (k === "molar" ? 0.78 : 0.62);
  const L = cx - w / 2;
  const R = cx + w / 2;
  const out: string[] = [];

  // roots
  const roots = k === "molar" ? (upper ? 3 : 2) : k === "premolar" && n % 2 === 0 ? 2 : 1;
  for (let i = 0; i < roots; i++) {
    const spread = roots === 1 ? 0 : (i / (roots - 1) - 0.5) * neck * 0.55;
    const rw = (neck / roots) * (roots === 1 ? 0.95 : 1.1);
    const x = cx + spread;
    const tipX = x + spread * 0.35 + (r() - 0.5) * w * 0.06;
    const tipY = yc + d * rootLen * (roots === 3 && i === 1 ? 0.8 : 0.92 + r() * 0.08);
    const root = `M${x - rw / 2},${yc} C${x - rw * 0.55},${yc + d * rootLen * 0.45} ${tipX - rw * 0.25},${tipY - d * rootLen * 0.12} ${tipX},${tipY} C${tipX + rw * 0.25},${tipY - d * rootLen * 0.12} ${x + rw * 0.55},${yc + d * rootLen * 0.45} ${x + rw / 2},${yc} Z`;
    out.push(`<path d="${root}" fill="none" stroke="#1d1d1d" stroke-width="${w * 0.07}"/>`); // PDL space
    out.push(`<path d="${root}" fill="#a9a9a9"/>`);
    out.push(`<path d="M${x},${yc} C${x},${yc + d * rootLen * 0.5} ${tipX},${tipY - d * rootLen * 0.3} ${tipX},${tipY - d * rootLen * 0.06}" fill="none" stroke="#4b4b4b" stroke-width="${rw * 0.16}" stroke-linecap="round"/>`); // canal
  }

  // crown: bulges past the neck, with cusps (or an incisal edge)
  const bulge = y0 + d * crownH * 0.55; // widest point of the crown
  const cusps = k === "molar" ? 2 : k === "premolar" ? 1 : 0;
  const b = -d * crownH * 0.07; // cusp tips poke toward the bite
  const edge =
    cusps === 2
      ? `Q${L + w * 0.28},${y0 + b} ${cx},${y0} Q${R - w * 0.28},${y0 + b} ${R - w * 0.08},${y0}`
      : cusps === 1
        ? `Q${cx},${y0 + b * 1.6} ${R - w * 0.08},${y0}`
        : `L${R - w * 0.08},${y0}`;
  const crownPath = `M${cx - neck / 2},${yc} C${L},${yc} ${L - w * 0.02},${bulge} ${L + w * 0.08},${y0} ${edge} C${R + w * 0.02},${bulge} ${R},${yc} ${cx + neck / 2},${yc} Z`;
  out.push(`<path d="${crownPath}" fill="#bdbdbd"/>`);
  // enamel cap: brighter band toward the biting edge
  const capY = y0 + d * crownH * 0.55;
  out.push(`<path d="M${L + w * 0.03},${capY} C${L},${(capY + y0) / 2} ${L + w * 0.04},${y0} ${L + w * 0.12},${y0} L${R - w * 0.12},${y0} C${R - w * 0.04},${y0} ${R},${(capY + y0) / 2} ${R - w * 0.03},${capY} Z" fill="#e4e4e4"/>`);
  // pulp chamber with horns, joining the canals
  const ph = crownH * 0.45;
  const py = yc - d * crownH * 0.05;
  out.push(`<path d="M${cx - neck * 0.28},${py} Q${cx - neck * 0.3},${py - d * ph} ${cx - neck * 0.16},${py - d * ph * 1.05} Q${cx},${py - d * ph * 0.7} ${cx + neck * 0.16},${py - d * ph * 1.05} Q${cx + neck * 0.3},${py - d * ph} ${cx + neck * 0.28},${py} Z" fill="#545454"/>`);
  // restoration (metal is the brightest thing on a radiograph)
  if (restore && k !== "incisor") {
    const fw = w * (0.32 + r() * 0.3);
    const fh = crownH * (0.35 + r() * 0.2);
    const fy = upper ? y0 - fh : y0;
    out.push(`<rect x="${cx - fw / 2}" y="${fy}" width="${fw}" height="${fh}" rx="${w * 0.08}" fill="#fdfdfd"/>`);
  }
  return out.join("");
}

function film(W: number, H: number, body: string, seed: number, bone: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="trab" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="4" seed="${seed}"/><feColorMatrix type="matrix" values="0 0 0 0 0.45  0 0 0 0 0.45  0 0 0 0 0.45  0 0 0 1.6 -0.55"/></filter>
    <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="1" seed="${seed + 7}"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope="0.22"/></feComponentTransfer></filter>
    <filter id="soft"><feGaussianBlur stdDeviation="1.4"/></filter>
    <radialGradient id="vig" cx="0.5" cy="0.5" r="0.72"><stop offset="0.6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.7"/></radialGradient>
    <clipPath id="boneClip">${bone}</clipPath>
  </defs>
  <rect width="100%" height="100%" fill="#1c1c1c"/>
  <g clip-path="url(#boneClip)"><rect width="100%" height="100%" fill="#5a5a5a"/><rect width="100%" height="100%" filter="url(#trab)"/></g>
  <g filter="url(#soft)">${body}</g>
  <rect width="100%" height="100%" filter="url(#grain)"/>
  <rect width="100%" height="100%" fill="url(#vig)"/>
</svg>`;
}

/** A periapical or bitewing film showing these teeth. */
export async function demoFilm(teeth: number[], kind: "periapical" | "bitewing", seed: number): Promise<Buffer> {
  const r = rand(seed);
  const parts: string[] = [];
  let svg: string;
  if (kind === "bitewing") {
    const W = 900;
    const H = 680;
    const upper = teeth.filter((n) => n <= 16).sort((a, b) => a - b);
    const lower = teeth.filter((n) => n > 16).sort((a, b) => b - a);
    const row = (list: number[], isUpper: boolean) => {
      const w = (W * 0.92) / Math.max(list.length, 2.4);
      const start = W / 2 - (w * list.length) / 2;
      list.forEach((n, i) => parts.push(tooth(n, isUpper, start + w * (i + 0.5), H / 2 + (isUpper ? -10 : 10), w * 0.97, H * 0.62, r, r() < 0.4)));
    };
    row(upper, true);
    row(lower, false);
    const crest = H * 0.2;
    svg = film(W, H, parts.join(""), seed, `<rect x="0" y="0" width="${W}" height="${crest}"/><rect x="0" y="${H - crest}" width="${W}" height="${crest}"/>`);
  } else {
    const W = 640;
    const H = 860;
    const isUpper = teeth[0] <= 16;
    const list = [...teeth].sort((a, b) => (isUpper ? a - b : b - a));
    const w = (W * 0.96) / Math.max(list.length, 2.6);
    const start = W / 2 - (w * list.length) / 2;
    const biteY = isUpper ? H * 0.86 : H * 0.14;
    list.forEach((n, i) => parts.push(tooth(n, isUpper, start + w * (i + 0.5), biteY, w * 0.97, H * 0.78, r, r() < 0.35)));
    const crestY = isUpper ? H * 0.6 : H * 0.4;
    svg = film(W, H, parts.join(""), seed, isUpper ? `<rect x="0" y="0" width="${W}" height="${crestY}"/>` : `<rect x="0" y="${crestY}" width="${W}" height="${H - crestY}"/>`);
  }
  return sharp(Buffer.from(svg)).grayscale().png().toBuffer();
}

/** A panoramic: both arches across a wide film. */
export async function demoPano(seed: number): Promise<Buffer> {
  const r = rand(seed);
  const W = 2000;
  const H = 1000;
  const parts: string[] = [];
  const step = (W * 0.8) / 14;
  const curve = (x: number) => Math.pow((x - W / 2) / (W / 2), 2) * 90;
  for (let i = 0; i < 14; i++) {
    const x = W * 0.1 + step * (i + 0.5);
    parts.push(tooth(i + 2, true, x, H * 0.5 - 6 - curve(x), step * 0.96, H * 0.4, r, r() < 0.25));
    parts.push(tooth(31 - i, false, x, H * 0.5 + 6 - curve(x), step * 0.96, H * 0.42, r, r() < 0.25));
  }
  const bone = `<path d="M0,${H * 0.08} Q${W / 2},${H * 0.42} ${W},${H * 0.08} L${W},${H * 0.36} Q${W / 2},${H * 0.52} 0,${H * 0.36} Z"/><path d="M0,${H * 0.62} Q${W / 2},${H * 0.62} ${W},${H * 0.62} L${W},${H} L0,${H} Z"/>`;
  return sharp(Buffer.from(film(W, H, parts.join(""), seed, bone))).grayscale().png().toBuffer();
}
