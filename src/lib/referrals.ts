/*
 * Referrals both ways: where new patients come from (another patient, a
 * doctor, an ad), and patients we send to specialists, followed until the
 * report comes back. Pure.
 */

import { daysBetween } from "./dates";

/** How a new patient found us. "Patient" and "Doctor" go with a named referrer. */
export const REFERRAL_SOURCES = ["Patient", "Doctor", "Insurance directory", "Google / search", "Website", "Social media", "Online booking", "Signage / walk-in", "Event", "Other"] as const;
export type ReferralSource = (typeof REFERRAL_SOURCES)[number];

export const SPECIALTIES = {
  endodontist: "Endodontist",
  oral_surgeon: "Oral surgeon",
  periodontist: "Periodontist",
  orthodontist: "Orthodontist",
  prosthodontist: "Prosthodontist",
  pediatric: "Pediatric dentist",
  general: "General dentist",
  physician: "Physician",
  other: "Other",
} as const;
export type Specialty = keyof typeof SPECIALTIES;

export const REFERRAL_ENCLOSURES = ["Radiographs", "Pano / CBCT", "Photos", "Perio chart", "Treatment notes", "Medical history"] as const;

export const URGENCY_LABEL = { routine: "Routine", soon: "Within 2 weeks", urgent: "Urgent" } as const;
export type Urgency = keyof typeof URGENCY_LABEL;

export type ReferralStatus = "sent" | "scheduled" | "completed" | "declined";
export const REFERRAL_STATUS_LABEL: Record<ReferralStatus, string> = { sent: "Waiting to book", scheduled: "Booked with specialist", completed: "Seen", declined: "Declined" };

/** Days before a referral nobody booked needs a call, by urgency. */
export const FOLLOW_UP_DAYS: Record<Urgency, number> = { urgent: 2, soon: 7, routine: 14 };
/** Days after the specialist visit before asking for the report. */
export const REPORT_DAYS = 7;

export type ReferralAlert = { level: "danger" | "warn" | "ok" | "info"; text: string };

/** What an open referral needs: a call to check the patient booked, or a nudge for the report. */
export function referralAlert(
  r: { status: ReferralStatus; urgency: Urgency; sentOn: string; visitOn: string | null; lastFollowUpOn: string | null },
  today: string,
  label: (iso: string) => string = (d) => d,
): ReferralAlert | null {
  const since = (d: string) => daysBetween(r.lastFollowUpOn && r.lastFollowUpOn > d ? r.lastFollowUpOn : d, today);
  if (r.status === "sent") {
    const waited = since(r.sentOn);
    const sent = daysBetween(r.sentOn, today);
    if (waited > FOLLOW_UP_DAYS[r.urgency]) return { level: r.urgency === "urgent" ? "danger" : "warn", text: `${r.urgency === "urgent" ? "Urgent and n" : "N"}ot booked ${sent} day${sent === 1 ? "" : "s"} after sending; check with the patient` };
    return { level: "info", text: `Sent ${sent === 0 ? "today" : `${sent} day${sent === 1 ? "" : "s"} ago`}; waiting for the patient to book` };
  }
  if (r.status === "scheduled") {
    if (!r.visitOn) return { level: "info", text: "Booked; visit date not known" };
    if (r.visitOn >= today) return { level: "ok", text: `Seeing the specialist ${label(r.visitOn)}` };
    if (since(r.visitOn) > REPORT_DAYS) return { level: "warn", text: `Seen ${label(r.visitOn)}; no report yet, ask the specialist for it` };
    return { level: "info", text: `Seen ${label(r.visitOn)}; waiting for the report` };
  }
  return null;
}

export const referralNeedsAttention = (a: ReferralAlert | null) => a != null && (a.level === "danger" || a.level === "warn");

/** The bucket a patient counts under in the sources report. */
export function sourceBucket(p: { referralSource: string | null; referredByPatientId: number | null; referredByContactId: number | null }): string {
  if (p.referredByPatientId) return "Patient";
  if (p.referredByContactId) return "Doctor";
  return p.referralSource || "Not recorded";
}
