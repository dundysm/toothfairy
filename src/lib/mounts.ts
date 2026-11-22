/*
 * Mount templates: where each film of a series sits and which teeth it shows.
 * Laid out the standard way (labial mounting): the patient's right is on the
 * viewer's left, upper teeth on top.
 */

export type Slot = { key: string; label: string; kind: "periapical" | "bitewing" | "intraoral_photo"; teeth: string[]; row: number; col: number; span?: number; landscape?: boolean };
export type MountTemplate = { key: string; label: string; cols: number; slots: Slot[] };

const pa = (key: string, label: string, teeth: number[], row: number, col: number): Slot => ({ key, label, kind: "periapical", teeth: teeth.map(String), row, col });
const bw = (key: string, label: string, teeth: number[], row: number, col: number, span = 1): Slot => ({ key, label, kind: "bitewing", teeth: teeth.map(String), row, col, span, landscape: true });

export const MOUNT_TEMPLATES: Record<string, MountTemplate> = {
  fmx18: {
    key: "fmx18",
    label: "Full-mouth series (18)",
    cols: 7,
    slots: [
      pa("ur-molar", "UR molars", [1, 2, 3], 0, 0),
      pa("ur-premolar", "UR premolars", [4, 5], 0, 1),
      pa("ur-canine", "UR canine", [6], 0, 2),
      pa("u-incisors", "Upper incisors", [7, 8, 9, 10], 0, 3),
      pa("ul-canine", "UL canine", [11], 0, 4),
      pa("ul-premolar", "UL premolars", [12, 13], 0, 5),
      pa("ul-molar", "UL molars", [14, 15, 16], 0, 6),
      bw("r-molar-bw", "R molar BW", [2, 3, 30, 31], 1, 0, 2),
      bw("r-premolar-bw", "R premolar BW", [4, 5, 28, 29], 1, 2, 1),
      bw("l-premolar-bw", "L premolar BW", [12, 13, 20, 21], 1, 4, 1),
      bw("l-molar-bw", "L molar BW", [14, 15, 18, 19], 1, 5, 2),
      pa("lr-molar", "LR molars", [30, 31, 32], 2, 0),
      pa("lr-premolar", "LR premolars", [28, 29], 2, 1),
      pa("lr-canine", "LR canine", [27], 2, 2),
      pa("l-incisors", "Lower incisors", [23, 24, 25, 26], 2, 3),
      pa("ll-canine", "LL canine", [22], 2, 4),
      pa("ll-premolar", "LL premolars", [20, 21], 2, 5),
      pa("ll-molar", "LL molars", [17, 18, 19], 2, 6),
    ],
  },
  bw4: {
    key: "bw4",
    label: "Bitewings (4)",
    cols: 4,
    slots: [
      bw("r-molar-bw", "R molar BW", [2, 3, 30, 31], 0, 0),
      bw("r-premolar-bw", "R premolar BW", [4, 5, 28, 29], 0, 1),
      bw("l-premolar-bw", "L premolar BW", [12, 13, 20, 21], 0, 2),
      bw("l-molar-bw", "L molar BW", [14, 15, 18, 19], 0, 3),
    ],
  },
  bw2: {
    key: "bw2",
    label: "Bitewings (2)",
    cols: 2,
    slots: [bw("r-bw", "Right BW", [2, 3, 4, 5, 28, 29, 30, 31], 0, 0), bw("l-bw", "Left BW", [12, 13, 14, 15, 18, 19, 20, 21], 0, 1)],
  },
};

export function slotOf(template: string, slot: string | null | undefined): Slot | null {
  if (!slot) return null;
  return MOUNT_TEMPLATES[template]?.slots.find((s) => s.key === slot) ?? null;
}

export const IMAGE_KIND_LABEL: Record<string, string> = {
  bitewing: "Bitewing",
  periapical: "Periapical",
  pano: "Panoramic",
  ceph: "Ceph",
  cbct: "CBCT",
  intraoral_photo: "Intraoral photo",
  extraoral_photo: "Extraoral photo",
  scan: "Scan",
  other: "Other",
};

export const XRAY_KINDS = new Set(["bitewing", "periapical", "pano", "ceph", "cbct"]);
