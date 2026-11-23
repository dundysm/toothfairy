/*
 * Lab cases: crowns, bridges, dentures, night guards made by an outside lab.
 * Pure: due dates, "send by" dates and the warnings staff need, so a patient
 * isn't sat in the chair for a crown that's still at the lab.
 */

import { addDays } from "./dates";
import { dayOfWeek } from "./availability";

export type LabStatus = "created" | "sent" | "received" | "seated" | "cancelled";

export const LAB_STATUS_LABEL: Record<LabStatus, string> = {
  created: "Not sent",
  sent: "At the lab",
  received: "Back in office",
  seated: "Seated",
  cancelled: "Cancelled",
};

/** What goes in the box with the prescription. */
export const ENCLOSURES = ["Upper impression", "Lower impression", "Digital scan", "Bite registration", "Opposing model", "Models", "Photos", "Shade tab", "Old appliance"] as const;

/** Suggestions for the material field (free text). */
export const MATERIALS = ["Zirconia", "Lithium disilicate (e.max)", "PFM", "Full cast gold", "Full cast noble", "Acrylic", "Flexible partial", "Cast metal partial", "Hard/soft guard"];

const weekend = (iso: string) => {
  const d = dayOfWeek(iso);
  return d === 0 || d === 6;
};

/** `n` working days (Mon–Fri, not a closed date) after `from`. Zero = `from` itself. */
export function addWorkingDays(from: string, n: number, closed: readonly string[] = []) {
  let d = from;
  let left = Math.max(0, Math.round(n));
  while (left > 0) {
    d = addDays(d, 1);
    if (!weekend(d) && !closed.includes(d)) left--;
  }
  return d;
}

/** `n` working days before `to`. */
export function subtractWorkingDays(to: string, n: number, closed: readonly string[] = []) {
  let d = to;
  let left = Math.max(0, Math.round(n));
  while (left > 0) {
    d = addDays(d, -1);
    if (!weekend(d) && !closed.includes(d)) left--;
  }
  return d;
}

/** Working days from `a` to `b` (negative when b is before a). */
export function workingDaysBetween(a: string, b: string, closed: readonly string[] = []) {
  if (a === b) return 0;
  const sign = a < b ? 1 : -1;
  let d = a;
  let n = 0;
  while (d !== b) {
    d = addDays(d, sign);
    if (!weekend(d) && !closed.includes(d)) n += sign;
  }
  return n;
}

/** The lab's turnaround for a case: the longest of its procedures' (per-code override, else the lab's default). */
export function turnaroundFor(lab: { turnaroundDays: number; turnarounds: Record<string, number> }, codes: readonly string[]) {
  if (!codes.length) return lab.turnaroundDays;
  return Math.max(...codes.map((c) => lab.turnarounds[c] ?? lab.turnaroundDays));
}

export type LabAlert = { level: "danger" | "warn" | "ok" | "info"; text: string };

/**
 * What a case needs, in one line. `seatDate` is the date of the visit it's
 * delivered at (null if none is booked); `turnaround` is the lab's working days
 * for this case, used to work out the send-by date before it's sent.
 */
export function labAlert(
  c: { status: LabStatus; sentOn: string | null; dueOn: string | null; receivedOn: string | null },
  opts: { today: string; seatDate: string | null; turnaround: number; closed?: readonly string[]; label?: (iso: string) => string },
): LabAlert | null {
  const { today, seatDate } = opts;
  const fmt = opts.label ?? ((d: string) => d);
  switch (c.status) {
    case "created": {
      if (!seatDate) return { level: "info", text: "Not sent yet" };
      const sendBy = subtractWorkingDays(seatDate, opts.turnaround, opts.closed);
      if (today > sendBy) return { level: "danger", text: `Not sent; won't be back by the seat visit ${fmt(seatDate)} unless the lab rushes it` };
      if (today === sendBy) return { level: "warn", text: `Send today to be back for ${fmt(seatDate)}` };
      return { level: "info", text: `Send by ${fmt(sendBy)}` };
    }
    case "sent": {
      if (c.dueOn && c.dueOn < today) {
        const late = workingDaysBetween(c.dueOn, today, opts.closed);
        return { level: "danger", text: `Overdue: was due ${fmt(c.dueOn)}${late > 0 ? ` (${late} working day${late === 1 ? "" : "s"} late)` : ""}` };
      }
      if (seatDate && seatDate < today) return { level: "danger", text: `Seat visit ${fmt(seatDate)} has passed; still at the lab` };
      if (c.dueOn && seatDate && c.dueOn > seatDate) return { level: "danger", text: `Due back ${fmt(c.dueOn)}, after the seat visit ${fmt(seatDate)}` };
      if (c.dueOn && seatDate && c.dueOn === seatDate) return { level: "warn", text: `Due back the day of the seat visit (${fmt(seatDate)})` };
      if (!seatDate) return { level: "info", text: c.dueOn ? `Due back ${fmt(c.dueOn)}; no seat visit booked` : "No due date; no seat visit booked" };
      return { level: "ok", text: c.dueOn ? `Due back ${fmt(c.dueOn)}` : "At the lab" };
    }
    case "received":
      if (!seatDate) return { level: "warn", text: "Back from the lab; book the seat visit" };
      if (seatDate < today) return { level: "warn", text: `Back from the lab; seat visit ${fmt(seatDate)} has passed` };
      return { level: "ok", text: `Ready to seat ${fmt(seatDate)}` };
    default:
      return null;
  }
}

/** Needs someone to do something: danger or warn. */
export const needsAttention = (a: LabAlert | null) => a != null && (a.level === "danger" || a.level === "warn");

/** Status after undoing a cancel, from the dates already recorded. */
export function reopenedStatus(c: { sentOn: string | null; receivedOn: string | null; seatedOn: string | null }): LabStatus {
  if (c.seatedOn) return "seated";
  if (c.receivedOn) return "received";
  if (c.sentOn) return "sent";
  return "created";
}
