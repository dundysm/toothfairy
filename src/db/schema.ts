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
  active: boolean("active").notNull().default(true),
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
    createdAt: createdAt(),
  },
  (t) => [index("appointments_day").on(t.practiceId, t.date)],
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
  (t) => [index("chart_entries_patient").on(t.patientId)],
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
    createdBy: integer("created_by").references((): AnyPgColumn => users.id),
    createdAt: createdAt(),
  },
  (t) => [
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
    message: text("message"),
    method: text("method").notNull().default("print"),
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
export const claimStatus = pgEnum("claim_status", ["draft", "sent", "accepted", "paid", "denied", "received", "void"]);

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
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("claims_practice_status").on(t.practiceId, t.status), index("claims_patient").on(t.patientId)],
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
