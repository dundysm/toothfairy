/*
 * Role-based permissions. One place to read who can do what.
 * Server actions and pages check these; the UI only hides what a role can't use.
 */

export const PERMISSIONS = [
  "schedule.view",
  "schedule.edit",
  "patients.view",
  "patients.edit",
  "messages.send", // read and answer patient texts (Messages inbox)
  "chart.view",
  "chart.edit", // includes completing procedures (posts charges), perio charting, drafting notes
  "notes.sign", // sign clinical notes (locks them); licensed clinicians
  "rx.write", // write and void prescriptions; the prescriber must be a dentist with a DEA number for controlled drugs
  "templates.manage", // clinical note templates
  "plans.edit", // build treatment plans, present them, record acceptance
  "insurance.edit", // carriers, plans, patient coverage
  "ledger.view",
  "ledger.post", // payments and adjustments
  "ledger.reverse", // reversals, voiding payments, refunds
  "ledger.close", // end-of-day close (locks posting dates)
  "claims.manage", // create, send, void claims; post insurance payments (also needs ledger.post)
  "reports.view",
  "staff.manage",
  "practice.manage", // billing identity, providers
  "audit.view",
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type Role = "owner" | "dentist" | "hygienist" | "assistant" | "front_desk" | "billing";

const clinical: Permission[] = ["schedule.view", "schedule.edit", "patients.view", "patients.edit", "chart.view", "chart.edit", "plans.edit", "ledger.view"];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  dentist: [...clinical, "messages.send", "notes.sign", "rx.write", "templates.manage", "reports.view"],
  hygienist: [...clinical, "notes.sign"],
  assistant: clinical,
  front_desk: ["schedule.view", "schedule.edit", "patients.view", "patients.edit", "messages.send", "chart.view", "plans.edit", "insurance.edit", "ledger.view", "ledger.post", "claims.manage"],
  billing: ["schedule.view", "patients.view", "patients.edit", "messages.send", "chart.view", "insurance.edit", "ledger.view", "ledger.post", "ledger.reverse", "ledger.close", "claims.manage", "reports.view"],
};

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Owner / admin",
  dentist: "Dentist",
  hygienist: "Hygienist",
  assistant: "Assistant",
  front_desk: "Front desk",
  billing: "Billing",
};

export function roleCan(role: Role, p: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(p);
}
