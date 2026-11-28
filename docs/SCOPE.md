# Toothfairy — scope

Goal: a complete dental practice management system (PMS) that a practice can
move onto entirely and run every day without Dentrix. "Complete" means every
job the front desk, clinical team, billing staff, and owner do in Dentrix today
has a home here.

Working name: **Toothfairy** (rename freely).

---

## 1. Modules (Dentrix-parity map)

Status key: ✅ built · 🟡 partial · ⬜ not started

### 1.1 Practice setup
| Feature | Status |
|---|---|
| Practice, locations (multi-office), operatories (chairs) | 🟡 |
| Providers (dentists, hygienists), staff users, roles & permissions | ✅ |
| Office hours (with lunch), closed dates, provider schedules (own weekly hours, usual chair, time off) | ✅ |
| Procedure code library (CDT, licensed separately — see §4) + practice fee schedules (UCR, PPO, cash) | 🟡 |
| Insurance carriers, plans, employers, coverage tables, PPO fee schedules | ✅ |
| Practice-defined lists: appointment types, referral sources, adjustment types, payment types, recall types | 🟡 |

### 1.2 Family file (patients)
| Feature | Status |
|---|---|
| Patient demographics, contact, preferred contact method, text consent / email opt-out | ✅ |
| Families / guarantors (one account pays for several patients) | ✅ |
| Primary / secondary insurance per patient, subscriber relationship, benefits used | ✅ |
| Medical history (patient forms, yearly update flag), allergies, medical alerts shown everywhere | ✅ |
| Patient notes ✅ · documents/attachments: upload (drag and drop, phone camera), checked by file contents, categories, viewer for PDF and images (TIFF/HEIC converted), archive not delete, every view audited; attached to claims and to referrals (specialist reports) ✅ · scanner (TWAIN) capture, OCR, sending attachments electronically with claims ⬜ | 🟡 |
| Referrals in and out — how each patient found us (source, referring patient or doctor), thank-you letters (patients not named to other patients), sources report with production; specialist directory, referral letters, follow-up list until the report is back ✅ · fax / direct secure messaging to specialists ⬜ | ✅ |
| Patient search (name, phone, DOB, chart #) | ✅ |

### 1.3 Scheduler
| Feature | Status |
|---|---|
| Day view by operatory, 10/15-min slots | ✅ |
| Book / move / cancel / mark broken; appointment status flow (scheduled → confirmed → arrived → seated → complete) | 🟡 |
| Week view (everyone, one provider or one chair), provider hours and time off shown, multi-location ⬜ | 🟡 |
| Find next available slot — online booking ✅; earlier times for ASAP visits ✅; staff "Find a time" (length, provider or kind, chair, days, time of day; respects provider hours, time off and the patient's own visits; from the schedule, patient, recall and unscheduled lists) ✅ | ✅ |
| ASAP list (preferences, fill openings from cancellations, earlier-time finder, text offers) ✅ · unscheduled treatment list (procedures attached to visits, book next phase, follow-up log) ✅ | ✅ |
| Recall (continuing care) — types, due dates from history, recall list, contact log, book from list | ✅ |
| Lab cases — lab directory with turnaround (per-code overrides), cases tied to planned procedures, sent / due / received / seated, remakes, printable lab slip, LAB badge + warnings on the schedule, lab bills by lab ✅ · lab portals / digital scan upload ⬜ | ✅ |
| Scheduled production per day / provider (attached procedures credited to their provider; recall visits at a typical value, marked estimated), daily goals, week totals ✅ | ✅ |

### 1.4 Clinical chart
| Feature | Status |
|---|---|
| Odontogram (32 permanent + 20 primary teeth), surfaces (M O D B/F L/I) | ✅ |
| Chart existing work, conditions, planned treatment, completed work | 🟡 |
| Perio chart (6-point probing, bleeding, recession, mobility, furcation) | ✅ |
| Clinical notes with templates, signed + locked | ✅ |
| Prescriptions — Rx list with usual directions, write from the patient (allergy classes incl. penicillin→cephalosporin, blood thinners + NSAIDs, codeine under 12, repeats), DEA check digit + schedule refill limits, printed pad (DEA only on controlled, quantity in words), void, prescription log ✅ · e-prescribing / EPCS (Surescripts) ⬜ | 🟡 |
| Imaging: mounts, viewer, compare, DICOM (uncompressed / JPEG baseline) ✅ · bridge agent to launch imaging software + import its exports ✅ · tested with a real sensor / vendor ⬜ · compressed DICOM, CBCT volumes, direct TWAIN capture, claim attachments ⬜ | 🟡 |

### 1.5 Treatment planning
| Feature | Status |
|---|---|
| Treatment plans with phases, alternate plans | ✅ |
| Insurance estimates per line (coverage %, deductibles, annual max remaining, PPO write-off, secondary COB) | ✅ |
| Case presentation (printable) + e-signature acceptance | ✅ |
| Treatment plan follow-up list — unbooked treatment with each patient's benefits left and estimated insurance / patient share, sort by insurance left, year-end "use your benefits" banner and message, batch text / email, case acceptance ✅ | ✅ |

### 1.6 Ledger & billing
| Feature | Status |
|---|---|
| Account ledger: charges (completed procedures), payments, adjustments, credits | ✅ |
| Guarantor balance, aging (0-30/31-60/61-90/90+) | ✅ |
| Payment posting (cash, check, card), split payments across family members, receipts, voids, refunds | ✅ |
| Card processing integration (online: Stripe Checkout behind a processor interface ✅; card-present terminal, card on file ⬜) | 🟡 |
| Patient statements (print ✅; emailed statements with birth-date-checked link ✅; texted statements + online card payment (Stripe Checkout) ✅) | ✅ |
| Payment plans (schedule, interest, late fees, Truth in Lending box, signed agreement, counted on statements and online payments) ✅ · finance charges (monthly run with preview, once per account per month) ✅ · collections (past-due list, call log, promises, letters, collection agency write-off and recoveries) ✅ · autopay from a card on file ⬜ | ✅ |
| Day sheet / end-of-day close, deposit slip | ✅ |

### 1.7 Insurance
| Feature | Status |
|---|---|
| Claims creation from completed procedures (ADA claim form data), claim checker, printable claim | ✅ |
| Electronic claims: 837D file generation ✅ · clearinghouse transmission + attachments ⬜ | 🟡 |
| Eligibility & benefits (270/271) | ⬜ |
| EOB posting by hand with write-offs ✅ · ERA (835) import and auto-posting (file upload; matched by claim and line, exceptions held with reasons) ✅ · ERA download straight from a clearinghouse ⬜ | ✅ |
| Pre-authorizations / predeterminations | ✅ |
| Outstanding claims tracking, insurance aging, secondary claims ✅ · corrected claims (replacement, frequency 7 + payer claim #), payer take-backs (by hand or from the ERA), rejected → fix and resend, resend log, cancellation (frequency 8), draft claim editing ✅ | ✅ |

### 1.8 Patient engagement
| Feature | Status |
|---|---|
| Appointment + recall reminders (text/email, confirm link) ✅ · SMS provider (Twilio, signed webhooks, delivery status) ✅ · email provider (SMTP, branded HTML, one-click unsubscribe, bounce/complaint blocking) ✅ · two-way texting (Messages inbox, reply C to confirm, STOP/START/HELP, after-hours auto-reply, unknown-number linking) ✅ | 🟡 |
| Online booking (visit types, open-slot search, approval mode, confirm/cancel links, chart matching) | ✅ |
| Digital intake forms / medical history, signed consents (link with birth-date check, tablet mode, review + apply to chart, editable versioned forms) | ✅ |
| Patient portal (balance, pay, forms) | ⬜ |
| Recall campaigns (batch send from the recall list) ✅ · reviews ⬜ | 🟡 |

### 1.9 Reporting
| Feature | Status |
|---|---|
| Production & collections by provider/date/location | 🟡 |
| Day sheet, A/R aging, insurance aging | ✅ |
| Scheduled vs. actual production against goal ✅ · case acceptance ✅ · hygiene reappointment rate ✅ | 🟡 |
| Custom report builder (patients, appointments, procedures, ledger, payments, claims, recalls; columns, filters with relative dates, totals / counts / averages grouped by the other columns, sort, saved and shared reports, 12 ready-made) ✅ · CSV download of any report and Export CSV on built-in reports and lists, audited ✅ | ✅ |

### 1.10 Platform & trust
| Feature | Status |
|---|---|
| Multi-tenant (every row scoped to a practice) | ✅ |
| Auth, roles, per-action permissions, password policy, lockout, session timeouts ✅ · two-step sign-in (authenticator app, recovery codes, owner can require it and reset it) ✅ · single sign-on (SAML / Google / Microsoft) ⬜ | ✅ |
| Audit log (who viewed/changed what, when) — HIPAA | ✅ |
| Encryption at rest + in transit, backups, point-in-time restore | ⬜ |
| Data migration: Dentrix CSV import with mapping, dry run, undo, reconciliation ✅ · validated against a real Dentrix export ⬜ · outstanding claims, perio charts, images/documents ⬜ · Eaglesoft / Open Dental ⬜ | 🟡 |
| Open, documented API + webhooks (the anti-Dentrix-lock-in feature) | ⬜ |
| Offline/degraded mode for the front desk | ⬜ |

---

## 2. Architecture

- **App:** Next.js (App Router) + TypeScript, server actions for mutations.
- **DB:** Postgres via Drizzle ORM. Dev uses **PGlite** (embedded Postgres, no
  install, file at `.data/pglite`). Production uses a normal Postgres
  (`DATABASE_URL`). Same schema, same SQL.
- **Money:** integer cents everywhere. Never floats.
- **Tenancy:** every table carries `practice_id`; every query filters on it.
- **Teeth:** universal numbering 1–32, primary teeth A–T. Surfaces stored as a
  normalized string in canonical order `MODBLFI` subset (e.g. `MOD`).
- **Ledger:** append-only. Corrections are reversing entries, never edits or
  deletes. Balance = sum of entries.
- **Audit:** every mutation writes an `audit_events` row.
- **Time:** timestamps stored UTC; appointment times stored as local wall-clock
  date + minutes-from-midnight per location (front desks think in local time).

## 3. Build order

1. **Foundation** — schema, seed, patients, families, scheduler day view,
   odontogram charting, ledger. *(this pass)*
2. ~~Auth, roles, audit viewer, MFA~~ (done: two-step sign-in with an authenticator app), practice setup screens.
3. ~~Treatment plans + insurance estimates; fee schedules per plan~~ (done; still to do: frequency limits, waiting periods, tx-plan follow-up list).
4. ~~Claims~~ (done: create, check, print, 837D, EOB posting, secondary, pre-auth; 835 ERA import and auto-posting; still to do: clearinghouse transmission, corrected claims, attachments).
5. ~~Payments, statements, day sheet / end of day~~ (done: family split payments, receipts, voids, refunds, deposits, printed statement runs, day sheet with A/R proof, closing days; emailed and texted statements with online card payment (Stripe); payment plans with interest, late fees and signed agreements; monthly finance charges; collections work list, letters and agency hand-off; still to do: card-present terminal, card on file / autopay).
6. ~~Perio chart, clinical notes with templates~~ (done: keyboard perio entry along the probing path, attachment graph, exam-to-exam comparison, finalize, print; notes with prompt templates, sign-to-lock with content hash, signed addenda; still to do: documents/attachments, voice perio entry, auto-lock of unsigned notes, medical history forms).
7. ~~Recall system, reminders~~ (done: recall types + list + contact log, booking from recall, automatic appointment/recall reminders with confirm links, templates, quiet hours, consent; two-way texting with a Twilio connection, reply-to-confirm and opt-out handling; email over SMTP with unsubscribe and bounce handling; still to do: saving photos patients text (MMS), test against a live Twilio number and a live SMTP provider). ~~Intake forms~~ (done: patient forms with birth-date-checked links, tablet mode, signatures with content hash, review of changes, apply to chart, versioned form editor, sent with online bookings; still to do: insurance card photo upload, forms in other languages, a locked-down kiosk mode). ~~Online booking~~ (done: public booking page, visit types, office hours, approval mode, cancel links, chart matching; still to do: deposits/card on file, booking for family members in one go).
8. Reports.
9. ~~Migration tools (Dentrix first)~~ (done: CSV import of patients/families, providers, insurance, fees, chart history, appointments, ledger history or balance forward, recall, notes; column mapping, dry-run check, one-transaction import, undo, reconciliation against Dentrix totals; still to do: test with a real Dentrix export, outstanding claims, perio charts, images and documents, other systems).
10. ~~Imaging bridge~~ (done: per-patient imaging with FMX/BW mounts, viewer, compare, calibrated measuring, DICOM; bridge agent with signed launch tickets and export-folder upload; still to do: verify against real imaging software, compressed DICOM, CBCT, direct sensor capture, attach images to claims), eligibility, ~~ERA auto-posting~~ (done from uploaded 835 files).

## 4. Things that need outside agreements before production

- **CDT procedure codes** are copyrighted by the ADA. Commercial software must
  license the code set. Dev seed uses a handful of codes with our own short
  descriptions; production must load the licensed file.
- **Clearinghouse** (claims, eligibility, ERA) — contract with one (e.g.
  DentalXChange, Change/Optum, Vyne, Tesia).
- **Card processor** — merchant agreement.
- **HIPAA** — BAAs with hosting, SMS, email providers; risk assessment.
- **SMS** — 10DLC registration for reminders.
- **E-prescribing** — Surescripts certification (usually through a partner such as DrFirst or DoseSpot); controlled substances (EPCS) also need DEA-compliant two-factor signing and an audit. Until then prescriptions are printed and signed.
- **Imaging software** — each vendor documents its own bridge (command line or patient file); confirm with the vendor and test on a real operatory PC before go-live.
