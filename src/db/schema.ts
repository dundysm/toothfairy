import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { PerioTeeth } from "../lib/perio";
import type { FormAnswers, FormField } from "../lib/forms";

/*
 * Conventions
 * - Every table carries practice_id (multi-tenant). Every query filters on it.
 * - Money is integer cents.
 * - Ledger is append-only: corrections are reversing entries.
 * - Appointment times are local wall-clock: date + minutes from midnight.
 */

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// ---------------------------------------------------------------- practice

export const practices = pgTable("practices", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull().default("America/New_York"),
  defaultFeeScheduleId: integer("default_fee_schedule_id"),
  // billing identity — goes on every claim
  billingName: text("billing_name"), // legal name as registered with payers
  taxId: text("tax_id"), // EIN, 9 digits
  npi: text("npi"), // type 2 (organization) NPI, 10 digits
  address1: text("address1"),
  city: text("city"),
  state: text("state"),
  zip: text("zip"),
  phone: text("phone"),
  submitterId: text("submitter_id"), // clearinghouse-assigned ID for electronic claims
  // billing office
  closedThrough: date("closed_through"), // end-of-day close: nothing may be posted on or before this date
  statementMessage: text("statement_message"), // default message printed on patient statements
  statementDueDays: integer("statement_due_days").notNull().default(21),
  // reminders
  remindersRunAt: timestamp("reminders_run_at", { withTimezone: true }), // last automatic/manual reminder run
  // online booking (public page at /book/<bookingSlug>)
  bookingEnabled: boolean("booking_enabled").notNull().default(false),
  bookingSlug: text("booking_slug").unique(),
  bookingAutoConfirm: boolean("booking_auto_confirm").notNull().default(true), // false: staff approve each request
  bookingLeadHours: integer("booking_lead_hours").notNull().default(4), // earliest bookable time from now
  bookingHorizonDays: integer("booking_horizon_days").notNull().default(60),
  bookingMessage: text("booking_message"), // shown on the booking page
  formsWithBooking: boolean("forms_with_booking").notNull().default(true), // new patients who book online get their intake forms
  // two-way texting
  smsNumber: text("sms_number"), // the practice's texting number (E.164); patient replies to it reach the Messages inbox
  smsAfterHoursReply: text("sms_after_hours_reply"), // sent once per 12 hours to texts that arrive while the office is closed; null = off
  smsQuickReplies: jsonb("sms_quick_replies").$type<string[]>().notNull().default([]),
  // email: who patient emails come from. Replies go to emailReplyTo (or the From address), the office's real inbox.
  emailFromName: text("email_from_name"), // null = the practice name
  emailFromAddress: text("email_from_address"), // must be an address the email provider lets this server send as
  emailReplyTo: text("email_reply_to"),
  // online payments (statement links get a Pay button). The card processor is set on the server; a practice with its own Stripe account sets its id here.
  onlinePaymentsEnabled: boolean("online_payments_enabled").notNull().default(false),
  paymentsAccountId: text("payments_account_id"), // Stripe Connect account (acct_…); null = the server's own Stripe account
  // finance charges: a monthly run adds interest on the past-due part of each balance (patients must have agreed to it in the financial policy)
  financeChargesEnabled: boolean("finance_charges_enabled").notNull().default(false),
  financeAprBps: integer("finance_apr_bps").notNull().default(0), // annual rate in basis points: 1800 = 18.00% a year = 1.50% a month
  financeAfterDays: integer("finance_after_days").notNull().default(30), // only money older than this is charged
  financeMinBalanceCents: integer("finance_min_balance_cents").notNull().default(1000), // skip accounts owing less
  financeMinChargeCents: integer("finance_min_charge_cents").notNull().default(0), // smallest charge posted (0 = none); check state law before setting one
  // collections: which accounts land on the past-due list, and the letters printed for them
  collectionAfterDays: integer("collection_after_days").notNull().default(60),
  collectionMinCents: integer("collection_min_cents").notNull().default(2500),
  collectionLetters: jsonb("collection_letters").$type<Partial<import("../lib/collections").CollectionLetters>>(), // null = the built-in wording
  // security: everyone must use two-step sign-in (an authenticator app code after the password)
  requireMfa: boolean("require_mfa").notNull().default(false),
  createdAt: createdAt(),
});

export const locations = pgTable("locations", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
  address: text("address"),
  phone: text("phone"),
  // office day, minutes from midnight
  opensMin: integer("opens_min").notNull().default(7 * 60),
  closesMin: integer("closes_min").notNull().default(18 * 60),
  slotMin: integer("slot_min").notNull().default(10),
  // weekly office hours: day of week ("0" = Sunday) -> open intervals in minutes from midnight (see src/lib/availability.ts)
  hours: jsonb("hours").$type<Record<string, { start: number; end: number }[]>>(),
  closedDates: jsonb("closed_dates").$type<string[]>().notNull().default([]), // holidays, staff training days
});

export const operatories = pgTable("operatories", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export const providerKind = pgEnum("provider_kind", ["dentist", "hygienist", "assistant"]);

export const providers = pgTable("providers", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  kind: providerKind("kind").notNull(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  abbr: text("abbr").notNull(),
  color: text("color").notNull().default("#5b8def"),
  npi: text("npi"),
  dea: text("dea"), // DEA registration: needed to prescribe controlled substances
  license: text("license"), // state license number, printed on prescriptions
  active: boolean("active").notNull().default(true),
  // weekly working hours, same shape as locations.hours; null = the office's hours
  hours: jsonb("hours").$type<Record<string, { start: number; end: number }[]>>(),
  defaultOperatoryId: integer("default_operatory_id").references((): AnyPgColumn => operatories.id), // the chair they usually work in
  dailyGoalCents: integer("daily_goal_cents"), // production goal for a working day
});

// ---------------------------------------------------------------- codes & fees

export const codeCategory = pgEnum("code_category", [
  "diagnostic",
  "preventive",
  "restorative",
  "endodontics",
  "periodontics",
  "prosthodontics",
  "oral_surgery",
  "orthodontics",
  "adjunctive",
  "condition", // charted findings, never billed (caries, missing, fracture...)
]);

export const procedureCodes = pgTable(
  "procedure_codes",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    code: text("code").notNull(),
    description: text("description").notNull(),
    abbr: text("abbr").notNull(),
    category: codeCategory("category").notNull(),
    // how the code is charted
    treatmentArea: text("treatment_area", {
      enum: ["mouth", "tooth", "surface", "quadrant", "arch"],
    })
      .notNull()
      .default("mouth"),
    defaultMinutes: integer("default_minutes").notNull().default(30),
    active: boolean("active").notNull().default(true),
  },
  (t) => [uniqueIndex("procedure_codes_practice_code").on(t.practiceId, t.code)],
);

export const feeSchedules = pgTable("fee_schedules", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
});

export const fees = pgTable(
  "fees",
  {
    id: serial("id").primaryKey(),
    feeScheduleId: integer("fee_schedule_id").notNull().references(() => feeSchedules.id),
    procedureCodeId: integer("procedure_code_id").notNull().references(() => procedureCodes.id),
    amountCents: integer("amount_cents").notNull(),
  },
  (t) => [uniqueIndex("fees_schedule_code").on(t.feeScheduleId, t.procedureCodeId)],
);

// ---------------------------------------------------------------- insurance

export const carriers = pgTable("carriers", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
  payerId: text("payer_id"), // electronic payer id for clearinghouse
  phone: text("phone"),
  address: text("address"),
});

export const insurancePlans = pgTable("insurance_plans", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  carrierId: integer("carrier_id").notNull().references(() => carriers.id),
  employer: text("employer"),
  groupNumber: text("group_number"),
  groupName: text("group_name"),
  feeScheduleId: integer("fee_schedule_id").references(() => feeSchedules.id),
  planName: text("plan_name"),
  annualMaxCents: integer("annual_max_cents"),
  deductibleCents: integer("deductible_cents"), // per person, per benefit (calendar) year
  // coverage percent by category, e.g. {"preventive":100,"restorative":80}
  coverage: jsonb("coverage").$type<Partial<Record<string, number>>>().notNull().default({}),
  // categories the deductible doesn't apply to (most plans waive it for diagnostic + preventive)
  deductibleExempt: jsonb("deductible_exempt").$type<string[]>().notNull().default(["diagnostic", "preventive"]),
});

export const patientInsurance = pgTable("patient_insurance", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  patientId: integer("patient_id").notNull().references((): AnyPgColumn => patients.id),
  planId: integer("plan_id").notNull().references(() => insurancePlans.id),
  ordinal: integer("ordinal").notNull().default(1), // 1 = primary, 2 = secondary
  subscriberPatientId: integer("subscriber_patient_id").references((): AnyPgColumn => patients.id),
  subscriberMemberId: text("subscriber_member_id"),
  relationship: text("relationship", {
    enum: ["self", "spouse", "child", "other"],
  })
    .notNull()
    .default("self"),
  // benefits already used / deductible already met elsewhere this year (entered by staff),
  // valid for priorYear only. Added to what this office has used.
  priorUsedCents: integer("prior_used_cents").notNull().default(0),
  priorDeductibleMetCents: integer("prior_deductible_met_cents").notNull().default(0),
  priorYear: integer("prior_year"),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- patients

export const patientStatus = pgEnum("patient_status", ["active", "inactive", "archived", "deceased"]);

export const patients = pgTable(
  "patients",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    chartNo: text("chart_no").notNull(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    preferredName: text("preferred_name"),
    birthDate: date("birth_date"),
    sex: text("sex", { enum: ["F", "M", "X", "U"] }).notNull().default("U"),
    phone: text("phone"),
    email: text("email"),
    address1: text("address1"),
    city: text("city"),
    state: text("state"),
    zip: text("zip"),
    // family / account. A guarantor's guarantor_id points at themself.
    guarantorId: integer("guarantor_id").references((): AnyPgColumn => patients.id),
    primaryProviderId: integer("primary_provider_id").references(() => providers.id),
    status: patientStatus("status").notNull().default("active"),
    medicalAlerts: text("medical_alerts"), // shown in red everywhere
    allergies: text("allergies"),
    notes: text("notes"),
    // how the patient wants to hear from us. Texts need consent (TCPA); email is allowed unless they opt out.
    contactPref: text("contact_pref", { enum: ["text", "email", "phone"] }),
    textOk: boolean("text_ok").notNull().default(false),
    emailOk: boolean("email_ok").notNull().default(true),
    statementByEmail: boolean("statement_by_email").notNull().default(false), // guarantors: email statements (a secure link) instead of mailing them
    statementByText: boolean("statement_by_text").notNull().default(false), // guarantors: text the statement link (needs text consent)
    noFinanceCharges: boolean("no_finance_charges").notNull().default(false), // guarantors: never charge this account finance charges
    // how they found us: a source, and the patient or doctor who sent them
    referralSource: text("referral_source"), // see REFERRAL_SOURCES in src/lib/referrals.ts
    referredByPatientId: integer("referred_by_patient_id").references((): AnyPgColumn => patients.id),
    referredByContactId: integer("referred_by_contact_id").references((): AnyPgColumn => referralContacts.id),
    referralNote: text("referral_note"),
    referralThankedOn: date("referral_thanked_on"), // thank-you letter sent to whoever referred them
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("patients_practice_chart").on(t.practiceId, t.chartNo),
    index("patients_practice_name").on(t.practiceId, t.lastName, t.firstName),
    index("patients_guarantor").on(t.guarantorId),
  ],
);

// ---------------------------------------------------------------- schedule

export const appointmentStatus = pgEnum("appointment_status", [
  "scheduled",
  "confirmed",
  "arrived",
  "seated",
  "complete",
  "broken", // no-show / late cancel
  "cancelled",
]);

export const appointments = pgTable(
  "appointments",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    operatoryId: integer("operatory_id").notNull().references(() => operatories.id),
    providerId: integer("provider_id").notNull().references(() => providers.id),
    date: date("date").notNull(),
    startMin: integer("start_min").notNull(),
    durationMin: integer("duration_min").notNull(),
    status: appointmentStatus("status").notNull().default("scheduled"),
    reason: text("reason"),
    note: text("note"),
    recallTypeId: integer("recall_type_id").references((): AnyPgColumn => recallTypes.id), // booked for this recall
    source: text("source", { enum: ["staff", "online"] }).notNull().default("staff"),
    pendingApproval: boolean("pending_approval").notNull().default(false), // online request holding the slot until staff approve it
    // ASAP list: the patient would take an earlier time if one opens up
    asap: boolean("asap").notNull().default(false),
    asapSince: timestamp("asap_since", { withTimezone: true }),
    asapNote: text("asap_note"),
    asapPrefs: jsonb("asap_prefs").$type<{ days?: number[]; fromMin?: number | null; toMin?: number | null }>(),
    createdAt: createdAt(),
  },
  (t) => [index("appointments_day").on(t.practiceId, t.date), index("appointments_patient").on(t.patientId)],
);

// ---------------------------------------------------------------- chart

export const chartStatus = pgEnum("chart_status", [
  "condition", // finding (caries, fracture, missing)
  "existing", // work done before / elsewhere
  "planned", // treatment plan
  "completed", // done here — posts a ledger charge
]);

export const treatmentPlans = pgTable("treatment_plans", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  patientId: integer("patient_id").notNull().references(() => patients.id),
  name: text("name").notNull().default("Treatment plan"),
  status: text("status", { enum: ["proposed", "accepted", "rejected", "completed"] })
    .notNull()
    .default("proposed"),
  notes: text("notes"),
  // case acceptance
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  signedName: text("signed_name"),
  signature: text("signature"), // PNG data URL drawn by the patient
  // estimate shown to the patient at signing — the record of what they agreed to
  acceptedEstimate: jsonb("accepted_estimate").$type<{ feeCents: number; insuranceCents: number; patientCents: number }>(),
  witnessUserId: integer("witness_user_id").references((): AnyPgColumn => users.id),
  createdAt: createdAt(),
});

export const chartEntries = pgTable(
  "chart_entries",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    procedureCodeId: integer("procedure_code_id").notNull().references(() => procedureCodes.id),
    tooth: text("tooth"), // "1".."32" or "A".."T"
    surfaces: text("surfaces"), // canonical order subset of MODBLFI
    // quadrant (UR/UL/LL/LR) or arch (U/L) for codes charted by area
    area: text("area", { enum: ["UR", "UL", "LL", "LR", "U", "L"] }),
    status: chartStatus("status").notNull(),
    providerId: integer("provider_id").references(() => providers.id),
    appointmentId: integer("appointment_id").references(() => appointments.id),
    treatmentPlanId: integer("treatment_plan_id").references(() => treatmentPlans.id),
    phase: integer("phase").notNull().default(1),
    feeCents: integer("fee_cents").notNull().default(0),
    // insurance estimate snapshot taken when the procedure is completed; feeds
    // "benefits used" and "deductible met" until real claims replace it
    insEstimateCents: integer("ins_estimate_cents"),
    dedAppliedCents: integer("ded_applied_cents"),
    completedOn: date("completed_on"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("chart_entries_patient").on(t.patientId), index("chart_entries_appt").on(t.appointmentId)],
);

// ---------------------------------------------------------------- ledger

export const ledgerKind = pgEnum("ledger_kind", [
  "charge", // + completed procedure
  "payment", // - patient payment
  "insurance_payment", // - carrier payment
  "adjustment", // +/- write-off, discount, finance charge
  "refund", // + money returned to the patient out of a credit balance
]);

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    guarantorId: integer("guarantor_id").notNull().references(() => patients.id),
    kind: ledgerKind("kind").notNull(),
    // signed: charges positive, payments negative, adjustments either way
    amountCents: integer("amount_cents").notNull(),
    postedOn: date("posted_on").notNull(),
    description: text("description").notNull(),
    method: text("method"), // cash, check, card, ...
    reference: text("reference"), // check #, card last4, claim #
    providerId: integer("provider_id").references(() => providers.id),
    chartEntryId: integer("chart_entry_id").references(() => chartEntries.id),
    reversesId: integer("reverses_id").references((): AnyPgColumn => ledgerEntries.id),
    claimId: integer("claim_id").references((): AnyPgColumn => claims.id), // insurance payments + write-offs
    paymentId: integer("payment_id").references((): AnyPgColumn => payments.id), // allocation of a received payment
    paymentPlanId: integer("payment_plan_id").references((): AnyPgColumn => paymentPlans.id), // payment plan interest + late fees
    // charges the system posts on its own carry a key, so running it twice never charges twice:
    // "plan:<id>:interest:<n>", "plan:<id>:late:<n>", "finance:<YYYY-MM>"
    chargeKey: text("charge_key"),
    chargeRunId: integer("charge_run_id").references((): AnyPgColumn => financeChargeRuns.id),
    createdBy: integer("created_by").references((): AnyPgColumn => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("ledger_charge_key").on(t.guarantorId, t.chargeKey).where(sql`charge_key is not null and reverses_id is null`),
    index("ledger_payment").on(t.paymentId),
    index("ledger_guarantor").on(t.guarantorId),
    index("ledger_patient").on(t.patientId),
    index("ledger_posted").on(t.practiceId, t.postedOn),
  ],
);

// ---------------------------------------------------------------- payments, deposits, statements

export const paymentSource = pgEnum("payment_source", ["patient", "insurance"]);

/**
 * Money received: one row per check / card swipe / EFT. Its ledger entries
 * (payment_id) say how it was split across family members. Voiding reverses
 * every allocation; the row stays for the deposit and audit trail.
 */
export const payments = pgTable(
  "payments",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    source: paymentSource("source").notNull(),
    guarantorId: integer("guarantor_id").notNull().references(() => patients.id),
    carrierId: integer("carrier_id").references(() => carriers.id),
    claimId: integer("claim_id").references((): AnyPgColumn => claims.id),
    method: text("method").notNull(), // cash, check, card, eft, other
    reference: text("reference"), // check #, card last 4, EFT trace
    amountCents: integer("amount_cents").notNull(), // positive
    receivedOn: date("received_on").notNull(),
    depositId: integer("deposit_id").references((): AnyPgColumn => deposits.id),
    // the part of this payment that counts toward the account's payment plan
    paymentPlanId: integer("payment_plan_id").references((): AnyPgColumn => paymentPlans.id),
    planCents: integer("plan_cents").notNull().default(0),
    remittanceId: integer("remittance_id").references((): AnyPgColumn => remittances.id), // insurance payments posted from an ERA
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: integer("voided_by").references((): AnyPgColumn => users.id),
    voidReason: text("void_reason"),
    createdBy: integer("created_by").references((): AnyPgColumn => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("payments_guarantor").on(t.guarantorId), index("payments_undeposited").on(t.practiceId, t.depositId)],
);

export const deposits = pgTable("deposits", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  depositedOn: date("deposited_on").notNull(),
  totalCents: integer("total_cents").notNull(),
  itemCount: integer("item_count").notNull(),
  note: text("note"),
  createdBy: integer("created_by").references((): AnyPgColumn => users.id),
  createdAt: createdAt(),
});

export type StatementLine = { postedOn: string; patient: string; description: string; amountCents: number };
export type StatementPlan = { planId: number; installmentCents: number; frequency: string; nextDueOn: string | null; pastDueCents: number; dueNowCents: number; balanceCents: number };

/** A statement is a snapshot: reprinting shows exactly what the patient was sent. */
export const statements = pgTable(
  "statements",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    guarantorId: integer("guarantor_id").notNull().references(() => patients.id),
    batch: text("batch"), // statements generated together share a batch id (for printing)
    statementDate: date("statement_date").notNull(),
    dueDate: date("due_date").notNull(),
    periodStart: date("period_start").notNull(), // activity shown is after this date
    previousBalanceCents: integer("previous_balance_cents").notNull(),
    balanceCents: integer("balance_cents").notNull(),
    pendingInsuranceCents: integer("pending_insurance_cents").notNull(),
    amountDueCents: integer("amount_due_cents").notNull(),
    aging: jsonb("aging").$type<{ current: number; d31_60: number; d61_90: number; over90: number }>().notNull(),
    lines: jsonb("lines").$type<StatementLine[]>().notNull(),
    plan: jsonb("plan").$type<StatementPlan>(), // the account's payment plan as of the statement (amount due counts the installment, not the whole plan balance)
    message: text("message"),
    method: text("method").notNull().default("print"), // print | email
    // emailed statements: a link to /s/<token>, opened with the guarantor's birth date
    emailedTo: text("emailed_to"),
    textedTo: text("texted_to"),
    viewTokenHash: text("view_token_hash").unique(),
    viewSessionHash: text("view_session_hash"),
    viewAttempts: integer("view_attempts").notNull().default(0),
    viewExpiresAt: timestamp("view_expires_at", { withTimezone: true }),
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    createdBy: integer("created_by").references((): AnyPgColumn => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("statements_guarantor").on(t.guarantorId), index("statements_batch").on(t.practiceId, t.batch)],
);

// ---------------------------------------------------------------- insurance claims

export const claimKind = pgEnum("claim_kind", ["claim", "predetermination"]);

/*
 * Lifecycle: draft -> sent -> (accepted) -> paid | denied ; draft/sent/accepted -> void.
 * "paid" includes partial payment; the lines say exactly what was paid.
 * Predeterminations: draft -> sent -> received (approved amounts recorded) | void.
 */
export const claimStatus = pgEnum("claim_status", ["draft", "sent", "accepted", "paid", "denied", "received", "replaced", "void"]);

export const claims = pgTable(
  "claims",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    kind: claimKind("kind").notNull().default("claim"),
    status: claimStatus("status").notNull().default("draft"),
    ordinal: integer("ordinal").notNull().default(1), // 1 primary, 2 secondary
    // coverage at the time of the claim (snapshot ids; plan details are re-read for printing)
    patientInsuranceId: integer("patient_insurance_id").references(() => patientInsurance.id),
    planId: integer("plan_id").notNull().references(() => insurancePlans.id),
    carrierId: integer("carrier_id").notNull().references(() => carriers.id),
    providerId: integer("provider_id").references(() => providers.id), // rendering/treating dentist
    primaryClaimId: integer("primary_claim_id").references((): AnyPgColumn => claims.id), // for secondary claims
    treatmentPlanId: integer("treatment_plan_id").references(() => treatmentPlans.id), // for predeterminations
    sendMethod: text("send_method", { enum: ["paper", "electronic"] }),
    payerClaimNumber: text("payer_claim_number"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    paidOn: date("paid_on"),
    paymentReference: text("payment_reference"), // check / EFT trace number
    remittanceId: integer("remittance_id").references((): AnyPgColumn => remittances.id), // posted from this ERA (835)
    note: text("note"), // remarks for the payer (ADA box 35; NTE on the 837D)
    // corrected claims: this claim replaces an earlier one with the payer (837 frequency 7, REF*F8)
    replacesClaimId: integer("replaces_claim_id").references((): AnyPgColumn => claims.id),
    replacesPayerClaimNumber: text("replaces_payer_claim_number"),
    // sent again with no answer (timely filing still runs from sentAt)
    resentAt: timestamp("resent_at", { withTimezone: true }),
    resendCount: integer("resend_count").notNull().default(0),
    // rejected before the payer took it in: back to draft to fix
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    rejectReason: text("reject_reason"),
    // a replaced claim's payment the payer took back
    recoupedOn: date("recouped_on"),
    recoupRemittanceId: integer("recoup_remittance_id").references((): AnyPgColumn => remittances.id),
    createdAt: createdAt(),
  },
  (t) => [index("claims_practice_status").on(t.practiceId, t.status), index("claims_patient").on(t.patientId), index("claims_replaces").on(t.replacesClaimId)],
);

export const claimLines = pgTable(
  "claim_lines",
  {
    id: serial("id").primaryKey(),
    claimId: integer("claim_id").notNull().references(() => claims.id),
    chartEntryId: integer("chart_entry_id").notNull().references(() => chartEntries.id),
    procedureCodeId: integer("procedure_code_id").notNull().references(() => procedureCodes.id),
    code: text("code").notNull(), // snapshot
    description: text("description").notNull(),
    tooth: text("tooth"),
    surfaces: text("surfaces"),
    area: text("area"),
    serviceDate: date("service_date"), // null for predeterminations
    feeCents: integer("fee_cents").notNull(),
    expectedCents: integer("expected_cents").notNull().default(0), // our estimate when the claim was made
    // adjudication (from the EOB / ERA)
    paidCents: integer("paid_cents"),
    writeoffCents: integer("writeoff_cents"),
    deductibleCents: integer("deductible_cents"),
    denialReason: text("denial_reason"),
    approvedCents: integer("approved_cents"), // predetermination result
    // for secondary claims: what primary paid on this line
    priorPaidCents: integer("prior_paid_cents"),
  },
  (t) => [index("claim_lines_claim").on(t.claimId), index("claim_lines_entry").on(t.chartEntryId)],
);

// ---------------------------------------------------------------- staff & sessions

export const userRole = pgEnum("user_role", ["owner", "dentist", "hygienist", "assistant", "front_desk", "billing"]);

export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    email: text("email").notNull(), // stored lowercase; unique across the system (login is by email)
    name: text("name").notNull(),
    role: userRole("role").notNull(),
    providerId: integer("provider_id").references(() => providers.id), // clinician's provider record
    passwordHash: text("password_hash").notNull(),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    active: boolean("active").notNull().default(true),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    // two-step sign-in: the authenticator app's shared secret, encrypted (src/lib/secret-box.ts)
    mfaSecret: text("mfa_secret"),
    mfaPendingSecret: text("mfa_pending_secret"), // being set up, not confirmed yet
    mfaEnabledAt: timestamp("mfa_enabled_at", { withTimezone: true }),
    mfaLastStep: integer("mfa_last_step"), // time step of the last code used: a code can't be used twice
    mfaRecoveryHashes: jsonb("mfa_recovery_hashes").$type<string[]>().notNull().default([]), // SHA-256 of each unused recovery code
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_email").on(t.email)],
);

/** Server-side sessions so they can be revoked. The cookie holds a random token; only its SHA-256 is stored. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(), // sha256(token), hex
    userId: integer("user_id").notNull().references(() => users.id),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user").on(t.userId)],
);

// ---------------------------------------------------------------- audit

export const auditEvents = pgTable(
  "audit_events",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    userId: integer("user_id").references(() => users.id),
    actor: text("actor").notNull(), // display name at the time of the event
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: integer("entity_id"),
    data: jsonb("data"),
    at: timestamp("at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [index("audit_practice_at").on(t.practiceId, t.at)],
);

// ---------------------------------------------------------------- clinical: perio + notes

/** One periodontal exam. Measurements live in `teeth` (see src/lib/perio.ts). Finalized exams are read-only. */
export const perioExams = pgTable(
  "perio_exams",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    examDate: date("exam_date").notNull(),
    providerId: integer("provider_id").references(() => providers.id),
    teeth: jsonb("teeth").$type<PerioTeeth>().notNull(),
    notes: text("notes"),
    stage: text("stage"), // clinician's diagnosis, e.g. "Stage II" (2017 AAP/EFP)
    grade: text("grade"), // e.g. "Grade B"
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    finalizedBy: integer("finalized_by").references(() => users.id),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("perio_exams_patient").on(t.patientId)],
);

export const noteStatus = pgEnum("note_status", ["draft", "signed"]);

/**
 * Clinical (progress) notes. A signed note never changes: corrections are
 * signed addenda (parent_id). content_hash is SHA-256 of the body at signing,
 * so later tampering would be detectable.
 */
export const clinicalNotes = pgTable(
  "clinical_notes",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    parentId: integer("parent_id").references((): AnyPgColumn => clinicalNotes.id),
    noteDate: date("note_date").notNull(),
    providerId: integer("provider_id").references(() => providers.id),
    body: text("body").notNull(),
    status: noteStatus("status").notNull().default("draft"),
    authorId: integer("author_id").notNull().references(() => users.id),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    signedBy: integer("signed_by").references(() => users.id),
    signedName: text("signed_name"),
    contentHash: text("content_hash"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("clinical_notes_patient").on(t.patientId), index("clinical_notes_parent").on(t.parentId)],
);

export const noteTemplates = pgTable("note_templates", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
  category: text("category"),
  body: text("body").notNull(),
  active: boolean("active").notNull().default(true),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- recall (continuing care) + patient communication

/**
 * A kind of recall: "Prophy every 6 months". Completing any of `codes` resets
 * the clock for a patient; the due date is the last one + intervalMonths
 * (see src/lib/recall.ts). Codes are CDT strings so the type survives fee and
 * code-library changes.
 */
export const recallTypes = pgTable("recall_types", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
  intervalMonths: integer("interval_months").notNull(),
  codes: jsonb("codes").$type<string[]>().notNull().default([]),
  minutes: integer("minutes").notNull().default(60), // default appointment length
  reason: text("reason"), // default appointment reason when booked from the recall list
  // typical fee for the visit, counted as scheduled production when nothing is attached to it; null = the first code's fee
  visitFeeCents: integer("visit_fee_cents"),
  autoAssign: boolean("auto_assign").notNull().default(true), // completing a code assigns the type
  remind: boolean("remind").notNull().default(true), // send recall reminders for it (x-ray types usually ride along with the cleaning)
  replacesTypeId: integer("replaces_type_id").references((): AnyPgColumn => recallTypes.id), // e.g. perio maintenance ends prophy recall
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

/** A patient on a recall. The due date isn't stored: it follows from their completed work, unless staff set one by hand. */
export const patientRecalls = pgTable(
  "patient_recalls",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    recallTypeId: integer("recall_type_id").notNull().references(() => recallTypes.id),
    active: boolean("active").notNull().default(true),
    inactiveReason: text("inactive_reason"),
    // a hand-set due date; it holds until the next qualifying procedure is completed after overrideSetOn
    dueOverride: date("due_override"),
    overrideSetOn: date("override_set_on"),
    note: text("note"),
    assignedOn: date("assigned_on").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("patient_recalls_unique").on(t.patientId, t.recallTypeId), index("patient_recalls_practice").on(t.practiceId)],
);

export const commChannel = pgEnum("comm_channel", ["sms", "email", "phone", "letter", "in_person"]);
export const commPurpose = pgEnum("comm_purpose", ["appointment_reminder", "recall_reminder", "confirmation", "manual", "treatment_followup", "asap_offer", "patient_text", "auto_reply", "statement", "payment_receipt"]);
export const commStatus = pgEnum("comm_status", ["queued", "sent", "failed", "logged", "delivered", "received"]);

/**
 * One text conversation per phone number. Every text to or from the number
 * (reminders included) belongs to it. A number can be shared by a family, so
 * patientId is who the office is talking to; it's empty for numbers that
 * match no patient (or several) until staff pick one.
 */
export const smsConversations = pgTable(
  "sms_conversations",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    phone: text("phone").notNull(), // E.164
    patientId: integer("patient_id").references((): AnyPgColumn => patients.id),
    status: text("status", { enum: ["open", "done"] }).notNull().default("open"),
    unread: integer("unread").notNull().default(0), // patient texts nobody has opened yet
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    // the number texted STOP: nothing may be texted to it until it texts START
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    optOutKeyword: text("opt_out_keyword"),
    optOutPatientIds: jsonb("opt_out_patient_ids").$type<number[]>().notNull().default([]), // whose text consent the STOP turned off (START turns it back on)
    autoReplyAt: timestamp("auto_reply_at", { withTimezone: true }), // last after-hours auto-reply
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("sms_conversations_phone").on(t.practiceId, t.phone), index("sms_conversations_recent").on(t.practiceId, t.lastMessageAt)],
);

/**
 * Email addresses nothing may be emailed to: the patient unsubscribed, the
 * address bounced for good, or they marked an email as spam. Removing the row
 * (staff, when the patient asks or the address is fixed) allows email again.
 */
/**
 * A patient paying a statement online. Created when they press Pay (pending),
 * marked paid when the card processor says so (its webhook, or the patient
 * coming back from checkout), which posts the payment to the ledger once.
 */
export const onlinePayments = pgTable(
  "online_payments",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    guarantorId: integer("guarantor_id").notNull().references((): AnyPgColumn => patients.id),
    statementId: integer("statement_id").references((): AnyPgColumn => statements.id),
    amountCents: integer("amount_cents").notNull(),
    status: text("status", { enum: ["pending", "paid", "expired", "failed"] }).notNull().default("pending"),
    processor: text("processor").notNull(), // stripe | dev
    sessionId: text("session_id").unique(), // the processor's checkout session
    processorPaymentId: text("processor_payment_id"), // Stripe payment intent
    cardBrand: text("card_brand"),
    cardLast4: text("card_last4"),
    successUrl: text("success_url").notNull(),
    cancelUrl: text("cancel_url").notNull(),
    paymentId: integer("payment_id").references((): AnyPgColumn => payments.id), // the ledger payment it became
    payerIp: text("payer_ip"),
    error: text("error"),
    createdAt: createdAt(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [index("online_payments_guarantor").on(t.guarantorId), index("online_payments_practice_at").on(t.practiceId, t.createdAt)],
);

export const emailSuppressions = pgTable(
  "email_suppressions",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    email: text("email").notNull(), // lowercased
    reason: text("reason", { enum: ["unsubscribe", "bounce", "complaint", "manual"] }).notNull(),
    detail: text("detail"), // the provider's bounce message, etc.
    communicationId: integer("communication_id").references((): AnyPgColumn => communications.id),
    consentOffPatientIds: jsonb("consent_off_patient_ids").$type<number[]>().notNull().default([]), // whose "email OK" this turned off (removing it turns them back on)
    createdBy: integer("created_by").references((): AnyPgColumn => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("email_suppressions_email").on(t.practiceId, t.email)],
);

/**
 * Every contact with a patient: automatic reminders, messages staff send, and
 * calls they log. Reminder messages carry a one-time confirm link; only the
 * SHA-256 of its token is stored.
 */
export const communications = pgTable(
  "communications",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").references(() => patients.id), // empty only for texts from a number that matches no patient
    channel: commChannel("channel").notNull(),
    direction: text("direction", { enum: ["out", "in"] }).notNull().default("out"),
    purpose: commPurpose("purpose").notNull(),
    status: commStatus("status").notNull(),
    outcome: text("outcome"), // phone calls: reached, left_message, no_answer, wrong_number, scheduled, declined
    appointmentId: integer("appointment_id").references(() => appointments.id),
    recallTypeId: integer("recall_type_id").references(() => recallTypes.id),
    recallDue: date("recall_due"), // the due date a recall reminder was about (one reminder per rule per due date)
    ruleId: integer("rule_id").references((): AnyPgColumn => reminderRules.id),
    toAddress: text("to_address"),
    fromAddress: text("from_address"), // incoming texts: the sender's number
    conversationId: integer("conversation_id").references(() => smsConversations.id),
    externalId: text("external_id"), // the SMS provider's message id (delivery updates and duplicate webhooks)
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    subject: text("subject"),
    body: text("body"),
    transport: text("transport"), // which sender handled it, e.g. "dev-outbox"
    error: text("error"),
    tokenHash: text("token_hash"),
    unsubscribeHash: text("unsubscribe_hash"), // emails: the one-click unsubscribe link's token
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    index("communications_patient").on(t.patientId),
    index("communications_appt").on(t.appointmentId),
    index("communications_practice_at").on(t.practiceId, t.createdAt),
    uniqueIndex("communications_token").on(t.tokenHash),
    uniqueIndex("communications_external").on(t.externalId),
    uniqueIndex("communications_unsubscribe").on(t.unsubscribeHash),
    index("communications_conversation").on(t.conversationId, t.createdAt),
  ],
);

/**
 * Automatic reminders. Appointment rules fire leadHours before the visit;
 * recall rules fire leadDays before the due date (negative = after, for
 * overdue notices).
 */
export const reminderRules = pgTable("reminder_rules", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  kind: text("kind", { enum: ["appointment", "recall"] }).notNull(),
  name: text("name").notNull(),
  leadHours: integer("lead_hours"),
  leadDays: integer("lead_days"),
  channel: text("channel", { enum: ["preferred", "sms", "email"] }).notNull().default("preferred"),
  smsBody: text("sms_body").notNull(),
  emailSubject: text("email_subject").notNull(),
  emailBody: text("email_body").notNull(),
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
});

// ---------------------------------------------------------------- data migration (Dentrix and others)

export type ImportOptions = { ledgerMode: "history" | "balance" | "none"; cutoverDate: string; closeBooks: boolean };

/**
 * One conversion run. Files are uploaded and mapped while it's a draft;
 * "Check" is a dry run; "Import" writes everything in one transaction and
 * records every created row in import_links so the run can be undone
 * (until the practice starts working on the imported records).
 */
export const importBatches = pgTable("import_batches", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  source: text("source").notNull().default("dentrix"),
  status: text("status", { enum: ["draft", "imported", "undone"] }).notNull().default("draft"),
  options: jsonb("options").$type<ImportOptions>().notNull(),
  report: jsonb("report"), // last check / import report
  prior: jsonb("prior").$type<{ closedThrough: string | null; defaultFeeScheduleId: number | null }>(), // practice settings before import, restored on undo
  reconcile: jsonb("reconcile").$type<Record<string, string>>(), // totals typed in from the old system's reports
  createdBy: integer("created_by").references(() => users.id),
  createdAt: createdAt(),
  importedAt: timestamp("imported_at", { withTimezone: true }),
  importedBy: integer("imported_by").references(() => users.id),
  undoneAt: timestamp("undone_at", { withTimezone: true }),
  undoneBy: integer("undone_by").references(() => users.id),
});

/** An uploaded export file (kept as text so it can be re-checked and re-mapped). */
export const importFiles = pgTable(
  "import_files",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    batchId: integer("batch_id").notNull().references(() => importBatches.id),
    entity: text("entity").notNull(), // patients, providers, procedures, ...
    filename: text("filename").notNull(),
    content: text("content").notNull(),
    rowCount: integer("row_count").notNull(),
    headers: jsonb("headers").$type<string[]>().notNull(),
    mapping: jsonb("mapping").$type<Record<string, number | null>>().notNull(), // field -> column index
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("import_files_batch_entity").on(t.batchId, t.entity)],
);

/** Every row an import created, with the old system's ID where there was one. Drives undo and re-runs. */
export const importLinks = pgTable(
  "import_links",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    batchId: integer("batch_id").notNull().references(() => importBatches.id),
    entity: text("entity").notNull(), // table name
    externalId: text("external_id"),
    localId: integer("local_id").notNull(),
  },
  (t) => [index("import_links_batch").on(t.batchId), index("import_links_lookup").on(t.practiceId, t.entity, t.externalId)],
);

// ---------------------------------------------------------------- imaging

export const imageKind = pgEnum("image_kind", ["bitewing", "periapical", "pano", "ceph", "cbct", "intraoral_photo", "extraoral_photo", "scan", "other"]);

/** A layout of images taken together, e.g. a full-mouth series (see src/lib/mounts.ts). */
export const imageMounts = pgTable(
  "image_mounts",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    template: text("template").notNull(), // fmx18, bw4, bw2, photos
    takenOn: date("taken_on").notNull(),
    note: text("note"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("image_mounts_patient").on(t.patientId)],
);

/**
 * One X-ray or photo. Files live in the image store (src/server/image-store.ts)
 * under random keys; the original is kept as received (DICOM included) next to
 * a viewing preview and a thumbnail. Images are part of the clinical record:
 * they're archived (with a reason), never deleted.
 */
export const images = pgTable(
  "images",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    kind: imageKind("kind").notNull(),
    teeth: jsonb("teeth").$type<string[]>().notNull().default([]),
    takenOn: date("taken_on").notNull(),
    description: text("description"),
    mountId: integer("mount_id").references(() => imageMounts.id),
    slot: text("slot"), // position in the mount template
    format: text("format").notNull(), // jpeg, png, tiff, webp, dicom
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    mmPerPixel: text("mm_per_pixel"), // from DICOM pixel spacing, for measuring (string to keep precision)
    dicom: jsonb("dicom").$type<Record<string, string>>(), // selected DICOM header fields
    source: text("source").notNull().default("upload"), // upload | bridge:<computer name>
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: integer("archived_by").references(() => users.id),
    archiveReason: text("archive_reason"),
  },
  (t) => [index("images_patient").on(t.patientId), index("images_mount").on(t.mountId)],
);

/**
 * An operatory computer running the imaging bridge agent (bridge/). The agent
 * holds a random token; only its SHA-256 is stored. The hash doubles as the
 * key that signs launch tickets, so a web page can't make the agent open
 * imaging software without Toothfairy's say-so.
 */
export const bridgeDevices = pgTable("bridge_devices", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: createdAt(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

// ---------------------------------------------------------------- online booking

/** A visit patients can book online, and where it can go (chairs, providers). */
export const bookingTypes = pgTable("booking_types", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
  description: text("description"),
  minutes: integer("minutes").notNull(),
  audience: text("audience", { enum: ["new", "existing", "both"] }).notNull().default("both"),
  providerKind: text("provider_kind", { enum: ["dentist", "hygienist", "any"] }).notNull().default("any"),
  providerIds: jsonb("provider_ids").$type<number[]>().notNull().default([]), // empty = any active provider of that kind
  operatoryIds: jsonb("operatory_ids").$type<number[]>().notNull().default([]), // empty = any chair
  recallTypeId: integer("recall_type_id").references(() => recallTypes.id), // booking it books this recall
  reason: text("reason"), // appointment reason on the schedule
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
});

/**
 * One online booking, with what the patient typed (kept as entered, for the
 * record and for review) and how it was matched to a patient. The manage link
 * token is stored only as its SHA-256.
 */
export const onlineBookings = pgTable(
  "online_bookings",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    bookingTypeId: integer("booking_type_id").notNull().references(() => bookingTypes.id),
    appointmentId: integer("appointment_id").references(() => appointments.id),
    patientId: integer("patient_id").references(() => patients.id),
    status: text("status", { enum: ["booked", "pending", "declined", "cancelled"] }).notNull(),
    needsReview: boolean("needs_review").notNull().default(false),
    match: text("match", { enum: ["existing", "created", "returning", "unmatched", "ambiguous"] }).notNull(), // how the patient was found
    saidNewPatient: boolean("said_new_patient").notNull(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    birthDate: date("birth_date").notNull(),
    phone: text("phone"),
    email: text("email"),
    textOk: boolean("text_ok").notNull().default(false),
    notes: text("notes"),
    insuranceCarrier: text("insurance_carrier"),
    insuranceMemberId: text("insurance_member_id"),
    tokenHash: text("token_hash").notNull(),
    ip: text("ip"),
    createdAt: createdAt(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: integer("decided_by").references(() => users.id),
    declineReason: text("decline_reason"),
  },
  (t) => [index("online_bookings_practice").on(t.practiceId, t.createdAt), uniqueIndex("online_bookings_token").on(t.tokenHash)],
);

// ---------------------------------------------------------------- patient forms (intake)

/**
 * A form patients fill in (registration, medical history, consents). Editing
 * bumps the version; each submission keeps a copy of the questions it
 * answered, so a signed form never changes under its signature.
 */
export const formTemplates = pgTable("form_templates", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  key: text("key").notNull(), // registration, medical, dental, hipaa, consent, custom-…
  name: text("name").notNull(),
  description: text("description"),
  version: integer("version").notNull().default(1),
  fields: jsonb("fields").$type<FormField[]>().notNull(),
  requiresSignature: boolean("requires_signature").notNull().default(false),
  newPatient: boolean("new_patient").notNull().default(true), // part of the new-patient packet
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A set of forms sent to one patient, opened with a link (token stored as SHA-256) after confirming their birth date. */
export const formPackets = pgTable(
  "form_packets",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    templateIds: jsonb("template_ids").$type<number[]>().notNull(),
    tokenHash: text("token_hash").notNull(),
    status: text("status", { enum: ["open", "completed", "cancelled"] }).notNull().default("open"),
    sentVia: text("sent_via", { enum: ["sms", "email", "link", "office", "booking"] }).notNull(),
    appointmentId: integer("appointment_id").references(() => appointments.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    sessionHash: text("session_hash"), // the browser that passed the birth-date check
    dobAttempts: integer("dob_attempts").notNull().default(0),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("form_packets_token").on(t.tokenHash), index("form_packets_patient").on(t.patientId)],
);

/** One completed form: the questions as asked, the answers, the signature, and a SHA-256 over all of it. */
export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    packetId: integer("packet_id").references(() => formPackets.id),
    templateId: integer("template_id").notNull().references(() => formTemplates.id),
    templateKey: text("template_key").notNull(),
    templateName: text("template_name").notNull(),
    templateVersion: integer("template_version").notNull(),
    fields: jsonb("fields").$type<FormField[]>().notNull(),
    answers: jsonb("answers").$type<FormAnswers>().notNull(),
    signature: text("signature"), // PNG data URL
    signedName: text("signed_name"),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    contentHash: text("content_hash").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedBy: integer("reviewed_by").references(() => users.id),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    appliedBy: integer("applied_by").references(() => users.id),
  },
  (t) => [index("form_submissions_patient").on(t.patientId, t.templateKey)],
);

// ---------------------------------------------------------------- provider time off

/** Vacation, a course, an afternoon off. A whole day (or days) unless start/end minutes are given. */
export const providerTimeOff = pgTable(
  "provider_time_off",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    providerId: integer("provider_id").notNull().references(() => providers.id),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    startMin: integer("start_min"), // part of a day (only when start and end dates are the same)
    endMin: integer("end_min"),
    reason: text("reason"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("provider_time_off_range").on(t.practiceId, t.startDate, t.endDate)],
);

// ---------------------------------------------------------------- lab cases

/** Dental labs the practice sends crowns, dentures, guards etc. to. */
export const labs = pgTable("labs", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(),
  contact: text("contact"),
  phone: text("phone"),
  email: text("email"),
  address: text("address"),
  website: text("website"),
  accountNo: text("account_no"), // the practice's account number at the lab
  // working days (Mon–Fri) from sending a case to having it back in the office
  turnaroundDays: integer("turnaround_days").notNull().default(10),
  // per procedure code overrides, e.g. { "D5110": 15 }
  turnarounds: jsonb("turnarounds").$type<Record<string, number>>().notNull().default({}),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const labCaseStatus = pgEnum("lab_case_status", [
  "created", // written up, not sent yet
  "sent",
  "received", // back in the office, not delivered yet
  "seated", // delivered to the patient
  "cancelled",
]);

export const labCases = pgTable(
  "lab_cases",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    labId: integer("lab_id").notNull().references(() => labs.id),
    providerId: integer("provider_id").references(() => providers.id), // prescribing dentist
    status: labCaseStatus("status").notNull().default("created"),
    description: text("description").notNull(), // "PFM crown #30"
    // the prescription
    shade: text("shade"),
    material: text("material"),
    enclosures: jsonb("enclosures").$type<string[]>().notNull().default([]), // impression, digital scan, bite, models…
    instructions: text("instructions"),
    labCaseNo: text("lab_case_no"), // the lab's own number for it
    // dates
    sentOn: date("sent_on"),
    dueOn: date("due_on"), // expected back in the office
    receivedOn: date("received_on"),
    seatedOn: date("seated_on"),
    cancelledOn: date("cancelled_on"),
    shipping: text("shipping"), // courier / tracking number
    receiveNote: text("receive_note"), // checked on arrival: fit, shade, anything wrong
    // the visit it's delivered at; when null, the visit its procedures are booked on
    seatAppointmentId: integer("seat_appointment_id").references(() => appointments.id),
    // lab bill
    costCents: integer("cost_cents"),
    invoiceNo: text("invoice_no"),
    remakeOfId: integer("remake_of_id").references((): AnyPgColumn => labCases.id),
    remakeReason: text("remake_reason"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("lab_cases_practice_status").on(t.practiceId, t.status), index("lab_cases_patient").on(t.patientId)],
);

/** Procedures a case is for (a bridge is several). A remake points at the same procedures. */
export const labCaseItems = pgTable(
  "lab_case_items",
  {
    id: serial("id").primaryKey(),
    labCaseId: integer("lab_case_id").notNull().references(() => labCases.id, { onDelete: "cascade" }),
    chartEntryId: integer("chart_entry_id").notNull().references(() => chartEntries.id),
  },
  (t) => [uniqueIndex("lab_case_items_unique").on(t.labCaseId, t.chartEntryId), index("lab_case_items_entry").on(t.chartEntryId)],
);

/** Case history: sent, received, due date moved, notes. */
export const labCaseEvents = pgTable(
  "lab_case_events",
  {
    id: serial("id").primaryKey(),
    labCaseId: integer("lab_case_id").notNull().references(() => labCases.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["created", "sent", "received", "seated", "cancelled", "reopened", "due_changed", "remake", "note"] }).notNull(),
    note: text("note"),
    userId: integer("user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("lab_case_events_case").on(t.labCaseId)],
);

// ---------------------------------------------------------------- prescriptions

export const rxSchedule = pgEnum("rx_schedule", ["II", "III", "IV", "V"]); // DEA controlled-substance schedule

/** The practice's Rx list: drugs it prescribes often, with the usual directions. */
export const rxTemplates = pgTable("rx_templates", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  category: text("category").notNull().default("Other"), // Antibiotic, Pain, Premedication, Rinse, Fluoride…
  drug: text("drug").notNull(), // "Amoxicillin"
  strength: text("strength"), // "500 mg"
  form: text("form"), // "capsule"
  quantity: integer("quantity").notNull(),
  sig: text("sig").notNull(), // directions for the patient
  refills: integer("refills").notNull().default(0),
  schedule: rxSchedule("schedule"),
  dispenseAsWritten: boolean("dispense_as_written").notNull().default(false),
  note: text("note"), // to the pharmacist
  active: boolean("active").notNull().default(true),
  sort: integer("sort").notNull().default(0),
});

export const prescriptions = pgTable(
  "prescriptions",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    providerId: integer("provider_id").notNull().references(() => providers.id), // prescriber
    templateId: integer("template_id").references(() => rxTemplates.id),
    drug: text("drug").notNull(),
    strength: text("strength"),
    form: text("form"),
    quantity: integer("quantity").notNull(),
    sig: text("sig").notNull(),
    refills: integer("refills").notNull().default(0),
    schedule: rxSchedule("schedule"),
    dispenseAsWritten: boolean("dispense_as_written").notNull().default(false),
    note: text("note"),
    writtenOn: date("written_on").notNull(),
    // warnings shown when it was written and accepted by the prescriber
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    printCount: integer("print_count").notNull().default(0),
    lastPrintedAt: timestamp("last_printed_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: integer("voided_by").references(() => users.id),
    voidReason: text("void_reason"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("prescriptions_patient").on(t.patientId), index("prescriptions_day").on(t.practiceId, t.writtenOn)],
);

// ---------------------------------------------------------------- referrals

/** Specialists we refer to and doctors who refer to us. */
export const referralContacts = pgTable("referral_contacts", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  name: text("name").notNull(), // "Dr. Priya Shah"
  practiceName: text("practice_name"),
  specialty: text("specialty").notNull().default("other"), // see SPECIALTIES in src/lib/referrals.ts
  phone: text("phone"),
  fax: text("fax"),
  email: text("email"),
  address: text("address"),
  npi: text("npi"),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const referralStatus = pgEnum("referral_status", [
  "sent", // letter sent; waiting for the patient to book
  "scheduled", // patient has a visit with the specialist
  "completed", // seen, report back
  "declined", // patient didn't go, or the specialist turned it down
]);

/** A patient sent to a specialist, followed until the report comes back. */
export const referrals = pgTable(
  "referrals",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    contactId: integer("contact_id").notNull().references(() => referralContacts.id),
    providerId: integer("provider_id").references(() => providers.id), // referring dentist
    reason: text("reason").notNull(), // "Evaluate #19 for RCT"
    teeth: text("teeth"), // "19, 30"
    urgency: text("urgency", { enum: ["routine", "soon", "urgent"] }).notNull().default("routine"),
    enclosures: jsonb("enclosures").$type<string[]>().notNull().default([]),
    status: referralStatus("status").notNull().default("sent"),
    sentOn: date("sent_on").notNull(),
    visitOn: date("visit_on"), // the patient's appointment with the specialist
    completedOn: date("completed_on"),
    report: text("report"), // what the specialist found / did
    declinedReason: text("declined_reason"),
    lastFollowUpOn: date("last_follow_up_on"),
    followUpNote: text("follow_up_note"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("referrals_practice_status").on(t.practiceId, t.status), index("referrals_patient").on(t.patientId)],
);

// ---------------------------------------------------------------- documents

/**
 * Files kept with a patient: consent forms, ID and insurance card scans,
 * EOBs, specialist reports, outside records. The file itself is in
 * TOOTHFAIRY_DOC_DIR under a random key (see src/db/doc-store.ts).
 */
export const documents = pgTable(
  "documents",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    category: text("category").notNull().default("other"), // see DOC_CATEGORIES in src/lib/documents.ts
    title: text("title").notNull(),
    filename: text("filename").notNull(), // as uploaded
    kind: text("kind", { enum: ["pdf", "image", "text", "office"] }).notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    hasPreview: boolean("has_preview").notNull().default(false), // image: preview.png + thumb.jpg written
    documentDate: date("document_date").notNull(), // the date on the document (signed, issued, received)
    note: text("note"),
    claimId: integer("claim_id").references(() => claims.id), // claim attachment, or the EOB for it
    referralId: integer("referral_id").references(() => referrals.id), // the specialist's report
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: integer("archived_by").references(() => users.id),
    archiveReason: text("archive_reason"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("documents_patient").on(t.patientId), index("documents_claim").on(t.claimId), index("documents_referral").on(t.referralId)],
);

// ---------------------------------------------------------------- report builder

/** A custom report someone saved: which source, columns, filters and sort (see ReportSpec in src/lib/report-builder.ts). Shared with everyone who can see reports. */
export const savedReports = pgTable(
  "saved_reports",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    name: text("name").notNull(),
    description: text("description"),
    spec: jsonb("spec").$type<import("../lib/report-builder").ReportSpec>().notNull(),
    createdBy: integer("created_by").references(() => users.id),
    updatedBy: integer("updated_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saved_reports_practice").on(t.practiceId)],
);

// ---------------------------------------------------------------- payment plans, finance charges, collections

export const planFrequency = pgEnum("plan_frequency", ["monthly", "biweekly", "weekly"]);
export const planStatus = pgEnum("plan_status", ["active", "completed", "cancelled"]);

/**
 * A payment agreement: part of an account's balance (the principal) paid off
 * in installments. Payments count toward it through payments.plan_cents;
 * interest and late fees are posted to the ledger as each installment comes
 * due (ledger_entries.payment_plan_id + charge_key). One active plan per account.
 */
export const paymentPlans = pgTable(
  "payment_plans",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    guarantorId: integer("guarantor_id").notNull().references(() => patients.id),
    status: planStatus("status").notNull().default("active"),
    principalCents: integer("principal_cents").notNull(), // amount financed
    aprBps: integer("apr_bps").notNull().default(0), // annual percentage rate in basis points
    installmentCents: integer("installment_cents").notNull(),
    installments: integer("installments").notNull(), // number of scheduled payments
    frequency: planFrequency("frequency").notNull().default("monthly"),
    startedOn: date("started_on").notNull(), // agreement date
    firstDueOn: date("first_due_on").notNull(),
    lateFeeCents: integer("late_fee_cents").notNull().default(0),
    graceDays: integer("grace_days").notNull().default(10), // an installment is late this many days after it's due
    note: text("note"),
    // what the patient was shown (Truth in Lending box), kept as agreed
    disclosure: jsonb("disclosure").$type<{ amountFinancedCents: number; financeChargeCents: number; totalOfPaymentsCents: number; aprBps: number }>().notNull(),
    signedName: text("signed_name"),
    signature: text("signature"), // PNG data URL; null = signed on paper (or not yet)
    signedAt: timestamp("signed_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: integer("ended_by").references(() => users.id),
    endReason: text("end_reason"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("payment_plans_guarantor").on(t.guarantorId),
    uniqueIndex("payment_plans_one_active").on(t.guarantorId).where(sql`status = 'active'`),
  ],
);

/** One monthly finance charge run: which rules applied and what it posted. */
export const financeChargeRuns = pgTable("finance_charge_runs", {
  id: serial("id").primaryKey(),
  practiceId: integer("practice_id").notNull().references(() => practices.id),
  period: text("period").notNull(), // YYYY-MM: an account is charged at most once per period
  runOn: date("run_on").notNull(),
  aprBps: integer("apr_bps").notNull(),
  afterDays: integer("after_days").notNull(),
  count: integer("count").notNull(),
  totalCents: integer("total_cents").notNull(),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: createdAt(),
});

export const collectionStage = pgEnum("collection_stage", ["working", "final_notice", "agency", "closed"]);

/** An account the office is collecting on: where it stands, the next step, any promise to pay. One per account. */
export const collectionAccounts = pgTable(
  "collection_accounts",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    guarantorId: integer("guarantor_id").notNull().references(() => patients.id),
    stage: collectionStage("stage").notNull().default("working"),
    nextActionOn: date("next_action_on"), // follow up on or after this day
    promiseCents: integer("promise_cents"),
    promiseOn: date("promise_on"), // promised to pay promiseCents by this day
    promiseMadeOn: date("promise_made_on"),
    finalNoticeOn: date("final_notice_on"),
    agencyName: text("agency_name"),
    sentToAgencyOn: date("sent_to_agency_on"),
    writtenOffCents: integer("written_off_cents").notNull().default(0), // balance written off when it went to the agency
    holdStatements: boolean("hold_statements").notNull().default(false), // the agency is collecting: no statements from us
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("collection_accounts_guarantor").on(t.practiceId, t.guarantorId)],
);

/** The collection log: calls, notes, letters, promises, stage changes, money from the agency. */
export const collectionEvents = pgTable(
  "collection_events",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    accountId: integer("account_id").notNull().references(() => collectionAccounts.id),
    kind: text("kind", { enum: ["note", "call", "letter", "promise", "stage", "agency_payment"] }).notNull(),
    body: text("body").notNull(),
    letter: text("letter"), // which letter was printed
    amountCents: integer("amount_cents"),
    onDate: date("on_date"),
    createdBy: integer("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("collection_events_account").on(t.accountId)],
);

// ---------------------------------------------------------------- electronic remittance (ERA / 835)

/**
 * One payment from an insurance company as described by an 835 file: the
 * check or EFT, and what it paid on each claim. A file can hold several.
 * The parsed remittance is kept (data); what each claim would post is worked
 * out against the claims as they stand when someone looks at it, and a claim
 * posted from it points back here (claims.remittance_id).
 */
export const remittances = pgTable(
  "remittances",
  {
    id: serial("id").primaryKey(),
    practiceId: integer("practice_id").notNull().references(() => practices.id),
    fileName: text("file_name").notNull(),
    hash: text("hash").notNull(), // SHA-256 of the transaction text: the same remittance can't be loaded twice
    payerName: text("payer_name"),
    payerId: text("payer_id"),
    traceNumber: text("trace_number"), // check number or EFT trace (TRN02)
    method: text("method"), // ACH, CHK, NON (no money: denials only), ...
    paymentCents: integer("payment_cents").notNull(),
    paymentDate: date("payment_date"),
    claimCount: integer("claim_count").notNull(),
    data: jsonb("data").$type<import("../lib/x12-835").Remittance>().notNull(),
    status: text("status", { enum: ["open", "done"] }).notNull().default("open"),
    uploadedBy: integer("uploaded_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("remittances_hash").on(t.practiceId, t.hash), index("remittances_practice").on(t.practiceId, t.createdAt)],
);

/**
 * The step between password and session for someone with two-step sign-in:
 * the cookie holds a random token (only its SHA-256 is stored), good for 10
 * minutes and 5 tries.
 */
export const loginChallenges = pgTable(
  "login_challenges",
  {
    id: text("id").primaryKey(), // sha256(token)
    userId: integer("user_id").notNull().references(() => users.id),
    next: text("next"), // where to go after
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("login_challenges_user").on(t.userId)],
);
