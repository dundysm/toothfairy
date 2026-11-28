# Toothfairy

A dental practice management system built to replace Dentrix end to end:
scheduling, family file, clinical charting, treatment planning, ledger and
billing, insurance, reporting.

Full feature map and build order: [docs/SCOPE.md](docs/SCOPE.md).

## Run it

```bash
npm install
npm run dev -- --port 3100
npm test          # unit tests + a fresh-install test (migrate, seed, money/clinical/recall invariants)
```

Open http://localhost:3100. No database to install: dev uses PGlite (Postgres
compiled to WASM) stored in `.data/pglite`. On first request it migrates and
loads a demo practice (4 chairs, 4 providers, ~25 patients in families, a week
of appointments, history, balances).

Reset the demo: stop the server and delete `.data/`.

### Demo sign-ins (dev seed only)

All share the password `demo-toothfairy-2026` (defined in `src/db/seed.ts`).

| Email | Role |
|---|---|
| owner@demo.test | Owner / admin — everything, incl. staff + audit log |
| dentist@demo.test | Dentist — clinical, signs notes, manages note templates, reports |
| hygienist@demo.test | Hygienist — clinical incl. perio and signing notes, view ledger |
| frontdesk@demo.test | Front desk — schedule, patients, post payments; chart view-only |
| billing@demo.test | Billing — ledger incl. voids / refunds, deposits, statements, closing days, reports; chart view-only |

A fresh production database (`TOOTHFAIRY_SEED=0`) has no users: the first visit
goes to `/setup` to create the real owner, and the owner adds staff from the
Staff screen with one-time passwords.

Production: set `DATABASE_URL` to a real Postgres; the same migrations run on
startup. For reminders also set `TOOTHFAIRY_PUBLIC_URL` (base of the confirm
links in messages) and `CRON_SECRET`, and call `POST /api/reminders/run` with
`Authorization: Bearer $CRON_SECRET` every 15 minutes (Vercel Cron sends that
header for you). The same call posts payment plan interest and late fees as
they come due (each charge once, however often it runs); without it, use
Billing → Payment plans → Post, and statements post them before they're made.

Two-step sign-in: set `TOOTHFAIRY_SECRET_KEY` (32+ random characters) so the
authenticator-app secrets stored in the database are encrypted with your own
key; production refuses to turn two-step sign-in on without it. Keep it safe:
changing it means everyone sets their authenticator app up again.

Texting: set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` (and optionally
`TWILIO_MESSAGING_SERVICE_SID`), enter the practice's texting number under
Practice settings → Texting, and point the number's incoming-message webhook at
`POST $TOOTHFAIRY_PUBLIC_URL/api/sms/inbound`. Delivery updates come back to
`/api/sms/status`. Every webhook is signature-checked. Until Twilio is set,
texts go to the dev outbox (development) or fail with a clear error (production).

Email: set `SMTP_URL` (for example `smtps://USER:PASS@email-smtp.us-east-1.amazonaws.com`)
or `SMTP_HOST` + `SMTP_PORT` + `SMTP_USER` + `SMTP_PASS`, using a provider that
signs a HIPAA BAA (Amazon SES, Google Workspace, Microsoft 365, Paubox…). Enter
the From address under Practice settings → Email (or set `EMAIL_FROM`), and
verify that domain with the provider (SPF + DKIM). For bounces and spam
complaints, set `EMAIL_WEBHOOK_SECRET` and send the provider's notifications to
`POST $TOOTHFAIRY_PUBLIC_URL/api/email/events` with `Authorization: Bearer
<secret>` (or as the basic-auth password, which is how Amazon SNS can send it;
SES notifications through SNS are understood as they are). Until SMTP is set,
emails go to the dev outbox or fail with a clear error, same as texts.

Online payments (text-to-pay): set `STRIPE_SECRET_KEY` and turn on Practice
settings → Online payments. Point a Stripe webhook (checkout.session events) at
`POST $TOOTHFAIRY_PUBLIC_URL/api/payments/stripe` and set
`STRIPE_WEBHOOK_SECRET`; payments are also picked up when the patient returns
from checkout, so a late webhook doesn't lose one. A practice with its own
Stripe account (Connect) enters its `acct_…` id there. Until Stripe is set,
development uses a test checkout page (no card, nothing charged) and production
hides the Pay button. Refund a card payment in Stripe as well as voiding it here.

Branding: the logo lives in `public/brand/` (source image, the sign-in emblem
and the sidebar mark); `src/app/icon.png` / `apple-icon.png` are cut from it.
Colours are the `--brand-*` and `--nav-*` tokens in `src/app/globals.css`.

## What works today

- **Scheduler** — day view by chair; click a slot to book (patient typeahead);
  drag to move; double-booking blocked; status flow scheduled → confirmed →
  arrived → seated → complete (or broken / cancelled); medical alerts flagged.
  Week view for everyone, one provider or one chair (overlaps side by side;
  drag to another day). Provider schedules: own weekly hours or office hours,
  a usual chair, and time off (whole or part days) under Schedule → Hours &
  time off. Time they aren't working is shaded; visits booked while their
  provider is off get a ⚠ and can be handed to another provider from the side
  panel; booking warns but allows; online booking only offers working hours.
  **Find a time** (schedule header, the patient header, and the recall and
  unscheduled treatment lists): length, a provider or any dentist / hygienist,
  chair, days of the week and time of day; it lists the first openings on each
  of the next days that have any (a chair and the provider both free, the
  provider working, not overlapping the patient's own visits), with how long
  each stays open. From the unscheduled list the length and dentist come from
  the next planned phase; from recall, the visit length and any hygienist.
  Book opens the booking form at that time with everything filled in.
  **Scheduled production**: each visit is worth the fees of the procedures
  attached to it, credited to each procedure's provider; a recall visit with
  nothing attached counts its recall type's typical value (set on the recall
  type; marked as estimated), and other empty visits count $0 and are flagged.
  The day view shows the total against the goals of the providers working that
  day, and each provider's share; the week view shows each day's total; the
  side panel shows a visit's value. Daily goals are set under Schedule → Hours
  & time off. Reports adds scheduled vs. actual production per provider, with
  actual measured against the goal to date and production lost to broken
  visits. Visible to roles that can see the ledger.
- **Follow-up lists** (Recall & lists) — **Treatment follow-up**: patients
  with planned procedures not on a live future visit, biggest first, with
  filters (plan accepted/proposed, provider, amount, age), next visit, last
  follow-up, log call / message, and Book (opens the schedule with the next
  phase pre-picked; length and reason come from the procedures). Procedures
  are attached to the visit they'll be done at; a cancelled, broken or missed
  visit puts them back on the list. "Mark done" on the visit completes them.
  Each patient shows their insurance picture: estimated insurance and patient
  share of the unbooked treatment (same engine as treatment plans, including
  the PPO discount), benefits left this year and deductible to go. Sort by
  insurance left; filter to patients whose insurance would still pay. In the
  last 60 days of the year a banner totals the benefits that would go unused
  and selects those patients; tick patients and send a follow-up or the "use
  your benefits before they renew" message by text or email (each by what
  they've agreed to). Case acceptance for the last 90 days is shown here, and
  for any range on Reports.
  **ASAP list**: visits whose patient would come sooner, with the days and
  times they can do. Cancelling or breaking a visit, or clicking a free slot,
  shows who on the list fits (their provider first, longest wait next); text
  the offer or move them in one click. Each ASAP patient also gets a list of
  earlier open times.
- **Lab cases** — labs with their turnaround in working days (longer or
  shorter per procedure code, closed dates skipped) and cases written up for a
  patient's planned procedures with the prescription (material, shade,
  what's enclosed, instructions). A case moves not sent → at the lab → back
  in office → seated; each step is dated and kept in the case history, and a
  remake carries the procedures and prescription to a new case. The list puts
  what needs doing first: not sent in time for the seat visit, overdue,
  due back after the seat visit, back with no seat visit booked. The seat visit
  is the one picked on the case or the visit its procedures are booked on;
  the schedule shows a LAB tag (red when it won't be back in time) and booking
  warns when picked treatment is still at the lab. Completing a case's last
  procedure marks it seated. Printable lab slip; lab fees by lab for the year.
- **Prescriptions** — the practice's Rx list (common dental antibiotics,
  premeds, pain, rinses, fluoride; usual adult directions) and a Prescriptions
  tab on each patient. Writing one checks the patient's allergies (by drug
  group, with penicillin → cephalosporin cross-reactivity), blood thinners with
  NSAIDs, codeine/tramadol under 12, and the same drug in the last two weeks;
  each warning must be ticked, and is kept with the prescription. Controlled
  substances need the dentist's DEA number (check digit validated under
  Practice → Providers); Schedule II can't have refills, III–V at most five.
  The printed pad shows the DEA number only on controlled prescriptions and
  writes their quantity in words; later copies say "reprint". Void with a
  reason. Prescription log (Reports → Prescription log), filterable to
  controlled substances. Not e-prescribing: that needs Surescripts.
- **Referrals** (Referrals in the menu, and a tab on each patient) — **In**:
  how the patient found us (a source, or the patient or doctor who sent them;
  online bookings are marked automatically), thank-you letters that mark the
  referral thanked (a patient's letter doesn't name whom they referred), and
  the referral sources report: new patients by source with what they've been
  charged since, and who referred whom. **Out**: a directory of specialists,
  referrals with reason, teeth, urgency and what's enclosed, a printable letter,
  and a follow-up list: not booked in time (2 days urgent, 1 week soon,
  2 weeks routine), or seen over a week ago with no report. Logging a call
  restarts the clock; record the report when it comes back.
- **Documents** (a tab on each patient) — consent forms, ID and insurance card
  scans, EOBs, specialist reports, outside records. Drag files in, pick them, or
  take a photo on a phone; the category is guessed from the file name and the
  date on the document is kept. Files are checked by their contents, not their
  name: PDF, JPEG, PNG, GIF, WebP, TIFF (fax scans) and HEIC (phone photos),
  Word, Excel, and plain text or CSV, up to 25 MB; HTML, SVG and anything else
  are refused. PDFs and images open in a viewer (TIFF/HEIC converted); the
  original always downloads unchanged. Documents are archived, never deleted,
  and every view and download is in the audit log. A claim has its own
  attachments list (narratives, x-ray reports, EOBs), and each referral can
  carry the specialist's report. Files live in `TOOTHFAIRY_DOC_DIR`
  (default `.data/documents`) under random names.
- **Patients** — search by name, phone, chart #, DOB; create / edit; families
  with a guarantor who owns the account; medical alerts and allergies shown in
  red/orange everywhere.
- **Chart** — odontogram (permanent + primary), 5-surface tooth maps oriented
  correctly per tooth, chart conditions / existing work / treatment plan /
  completed work; composites auto-code from surface count and tooth position;
  complete planned work in batches.
- **Treatment plans** — several plans per patient (alternates compare side by
  side), phases, move procedures between plans/phases; per-line insurance
  estimate; patient signs on screen (signature + the estimate they saw are
  stored); printable presentation; plans close themselves when all work is done.
- **Insurance** — carriers, employer group plans, coverage % by category,
  deductible (waivable per category), annual max, PPO fee schedules; primary +
  secondary per patient with subscriber/relationship; "benefits used" from
  procedures completed this year plus amounts used elsewhere. Estimate engine
  (`src/lib/estimate.ts`, unit-tested): PPO allowed fee + write-off,
  deductible, coverage %, annual max cap, secondary coordination of benefits.
- **Claims** — bill completed procedures (one claim per treating dentist, or
  batch-bill everything); claim checker blocks what payers reject (NPI check
  digit, member ID, tooth/surface, address...); printable claim with ADA-form
  fields; 837D file download for a clearinghouse; post EOBs line by line
  (paid / write-off / deductible / denial) straight to the ledger; undo a
  payment; automatic secondary claims with primary's payment (COB);
  pre-authorizations from a treatment plan; outstanding claims + insurance
  aging. Practice settings hold billing identity (NPI, EIN, address) and
  provider NPIs.
- **Corrected claims and resubmission** — a draft claim can be fixed in place:
  tooth / surfaces / quadrant (also corrected on the procedure in the chart),
  date of service, take a procedure off, add the patient's unbilled work, and
  remarks for the payer (ADA box 35, NTE on the 837D). "Correct claim" on a
  claim the payer already has makes a corrected copy that goes out as a
  replacement (837D frequency 7 with the payer's claim number for the
  original); when it's sent the original becomes Replaced. If the original
  was paid, the payer's take-back reverses its payment and write-off (tick it
  while posting the corrected EOB, use "Payer took back payment", or let the
  ERA do it: a reversal of a replaced claim posts on its own when the amount
  matches). "Rejected — fix it" puts a claim the clearinghouse bounced back
  to draft with the reason; "Sent it again" records a resend; a voided claim
  that went out electronically can download a cancellation (frequency 8).
- **ERA (835) auto-posting** — Claims → ERAs: load the 835 files your
  clearinghouse gives you (drag and drop, several at once; a file loaded twice
  is skipped). Each payment (check or EFT) lists its claims, matched by the
  claim number the 837 sends and, line by line, by the line ID each 837 line
  now carries (or code and date). Clean claims post in one click: insurance
  payment dated the payment date (or the first open day) with the trace
  number, contractual write-offs (CO / PI), deductible, patient share, and
  denial reasons in plain words (CARC codes). A claim the payer reversed (other
  than a replaced claim's take-back), one
  from another system, a line the payer left out, claim-level adjustments on
  a multi-line claim, negative amounts, or a claim billed to a different
  carrier are held with the reason. The payment is checked against the claims
  and provider-level adjustments (interest, recoveries), which are shown but
  posted by hand. Claims show which ERA paid them; undoing a payment puts the
  claim back on its ERA. In development, "Make a test ERA" writes one for some
  outstanding claims.
- **Perio chart** — six sites per tooth: probing depth, recession (negative
  for overgrowth), bleeding, suppuration, plaque, mobility, furcation, missing
  and implant teeth. Type along the standard probing path (1→16 facial, 16→1
  lingual, 17→32 lingual, 32→17 facial; missing teeth skipped), with B / S / P
  for bleeding, suppuration and plaque; autosaves. Graph of gingival margin and
  attachment level; summary (sites ≥4 / ≥6 mm, bleeding %, max attachment
  loss); 2+ mm changes against any earlier exam; the clinician's stage/grade;
  finalize to lock; printable chart.
- **Imaging** — X-rays and photos on each patient's Imaging tab: full-mouth
  series (18), 4- and 2-film bitewing mounts laid out patient's-right-on-left
  with each slot's teeth; panos, photos and anything else by date; upload
  JPEG / PNG / TIFF / HEIC / DICOM (uncompressed or JPEG baseline; 12-bit
  windowing, MONOCHROME1, pixel spacing). Viewer with zoom, pan, brightness,
  contrast, invert, rotate, flip, a calibrated ruler (mm from DICOM spacing),
  and side-by-side compare of two images. Originals kept byte-for-byte
  (SHA-256 recorded) next to a preview and thumbnail; images are archived with
  a reason, never deleted; downloads are audited. Storage in
  `TOOTHFAIRY_IMAGE_DIR` (default `.data/images`).
- **Imaging bridge** — `bridge/toothfairy-bridge.mjs`, a no-dependency Node
  agent for operatory PCs: **Open in imaging software** sends it a ticket the
  server signed for that computer (60 s, single use); it starts the program
  configured on that PC with the patient's details as arguments (or a patient
  file), then uploads new images from the export folder to that patient. Add,
  pair and revoke computers under Practice → Imaging computers. See
  `bridge/README.md`.
- **Clinical notes** — templates with pick-one and free-text prompts plus
  today's completed procedures; drafts, sign to lock (signer and a SHA-256 of
  the text are stored), corrections only as signed addenda; dentists manage
  templates.
- **Patient forms (intake)** — patient information, medical history, dental
  history, privacy notice and consent/financial policy (editable, versioned;
  add your own). Text or email a link, or hand over a tablet ("Fill in on this
  device"); new patients who book online get theirs automatically. The link
  shows nothing personal until the patient's birth date matches (five tries,
  then locked). Prefilled from the chart and last time's answers; typed name +
  drawn signature where needed; each form stored with the exact questions
  asked and a SHA-256 over questions, answers and signature. Staff see what
  changed since last time, and approve which answers update the chart —
  contact details, text consent, allergies, and medical alerts built from
  "yes" answers. Header shows when the medical history was last updated
  (flagged after a year). Printable signed copy.
- **Online booking** — a public page per practice (`/book/<link>`, demo:
  `/book/demo-family-dental`): new or current patient → visit type → open
  times → details → booked (or a request held for staff approval), with a
  text/email confirmation, an add-to-calendar file and a link to cancel. Times
  come from office hours (lunch gaps, closed dates), each visit type's chairs
  and providers, existing appointments in both the chair and the provider's
  day, a lead time and a booking horizon; the time is re-checked at submit so
  two people can't take it. Patients are matched to their chart by name and
  birth date (phone/email break ties; it never guesses between two people);
  anything doubtful is flagged for staff. Online bookings show on the schedule
  (ONLINE / dashed REQUEST) with Approve / Decline and what the patient typed;
  a list under Schedule → online bookings. Rate-limited, with a bot honeypot.
  Settings, hours and visit types live under Practice settings.
- **Recall & reminders** — recall types (cleaning every 6 months, perio
  maintenance every 3, bitewings, FMX/pano) keyed to procedure codes: completing
  one puts the patient on that recall and restarts the clock; perio maintenance
  takes them off cleaning recall. Due dates come from visit history, or a date
  set by hand that holds until the next visit. Recall list (overdue / due soon,
  booked or not, by type and provider) with call logging, texts/emails from
  templates, batch sends and a printable call list; x-rays that are due ride
  along on the cleaning row. "Book" opens the schedule with the patient and
  recall pre-filled (and adds BWX when due). Automatic appointment reminders
  (2 days and 2 hours before) with a confirm link the patient taps — it marks
  the visit confirmed — and recall reminders (2 weeks before due, 1 month
  overdue); editable templates with live preview and text-segment count; quiet
  hours 9 PM–8 AM; texts only with recorded consent; full contact log per
  patient and practice-wide. Texts go through Twilio once it's configured
  (see above); no email provider is connected yet. Without a provider,
  development messages land in a dev outbox shown on screen and production
  fails loudly.
- **Two-way texting** (Messages) — one conversation per phone number, holding
  everything texted to it (reminders, staff texts, automatic replies) and
  everything the patient sends back. Inbox with Needs reply / Unread / Done,
  search, unread badge in the sidebar, refreshes itself. Replying "C" or "Yes"
  right after an appointment reminder confirms the visit (every reminded visit
  on that phone, family included) and texts back a confirmation. A "yes" that
  answers a staff text doesn't confirm anything. STOP and the other carrier
  keywords stop all texts to the number and turn off text consent for whoever
  uses it, so reminders fall back to email. START undoes it. CANCEL also opts
  out but is flagged, since the patient may have meant their appointment.
  HELP is answered. An optional auto-reply goes out when the office is closed
  (office hours and closed days, once per 12 hours per number). Texts from
  numbers that match no patient (or a shared family number) can be linked to
  the right patient. Staff can reply once a number has texted in; starting a
  conversation needs recorded consent. Quick replies are editable. "Text" on
  the patient header opens their conversation. In the dev outbox, "Simulate a
  patient reply" runs a text through the same path a real reply takes.
- **Email** — every patient email (reminders, follow-ups, form links,
  statements, staff messages) goes out over SMTP as a branded HTML email with a
  plain-text part, the practice's name, address and phone, and Reply-To set to
  the office inbox. Each carries its own unsubscribe link plus one-click
  unsubscribe headers (`List-Unsubscribe` / RFC 8058, which Gmail and Yahoo
  require). Unsubscribes, addresses the mail server refuses, hard bounces and
  spam complaints put the address on a blocked list: nothing more is emailed to
  it and "Email OK" turns off for everyone using it. Staff see the list under
  Practice settings → Email and can remove an address (which turns "Email OK"
  back on), block one by hand, or send themselves a test email. "View the
  email" in the contact log shows exactly what the patient got.
- **Emailed statements** — guarantors can choose emailed statements (Patient
  info). A statement run emails those accounts a link (no amounts in the email
  itself) and prints the rest; an account whose address is blocked falls back
  to print and is flagged. The link opens the statement after the account
  holder's birth date matches (five wrong tries lock it; links last 90 days),
  with a print button. "Email statement" on the ledger sends one now. Runs and
  ledgers show what was emailed and whether it was opened.
- **Text-to-pay** — guarantors can also choose texted statements (needs text
  consent): the same link by text ("View & pay"), threaded in Messages; a
  number that texted STOP falls back to email or print. With online payments
  on, the statement page has a Pay box (amount due, full balance or another
  amount) that opens the card processor's checkout; card numbers never touch
  Toothfairy and only the amount and practice name are sent. The payment posts
  to the family ledger once (card, split oldest balance first, dated after any
  closed day), the patient gets an email or text receipt, and staff see it on
  the ledger, the day sheet, the run ("paid online") and a "Paid online" list
  on Statements.
- **Payment plans** — from the ledger ("Payment plan…"): put part or all of the
  balance on a plan, by number of payments or payment amount, monthly / every
  2 weeks / weekly, with optional interest (APR) and a late fee after a grace
  period. A live preview shows the schedule and the Truth in Lending numbers
  (APR, finance charge, amount financed, total of payments); the printable
  agreement carries them, and the patient signs on screen (or on paper).
  Payments count toward the plan (at the desk the plan's installment comes
  first, editable; online payments the same), interest is charged each period
  on what's actually still owed (on-time payers pay exactly the schedule) and
  late fees post once per missed installment. Statements ask for the plan's
  installment, not its whole balance, plus anything owed outside it. Billing →
  Payment plans lists active plans (behind ones in red), and the patient header
  shows a plan badge. Paid-off plans complete on their own; a voided payment
  reopens them.
- **Finance charges** — off until the owner sets a yearly rate: a monthly run
  (Billing → Finance charges) previews each account's charge on money older
  than 30 / 60 / 90 days (insurance still expected isn't charged), lets you
  untick accounts, and posts once per account per month. Accounts on a plan,
  at an agency, or marked "no finance charges" on Patient info are skipped.
- **Collections** — Billing → Collections lists past-due accounts (cut-off and
  smallest amount are settings; plans behind past their grace period too).
  Work an account from its page: log calls and notes with a follow-up date,
  record promises to pay (flagged broken if the money doesn't come by the
  day), and print letters (friendly reminder, past due, final notice; wording
  editable, filled in per account) one at a time or in a batch. Sending an
  account to a collection agency writes the balance off (optional), stops
  statements and finance charges and ends any plan; money the agency sends back
  is posted so the account stays at zero. The patient header and ledger show
  the collection status.
- **Ledger** — family account; completing a procedure posts the charge;
  patient + insurance payments; credit/debit adjustments; append-only with
  reversals (reversing a procedure charge puts it back on the treatment plan);
  FIFO aging 0-30 / 31-60 / 61-90 / 90+.
- **Billing office** — take a payment once and split it across the family
  (oldest balance first, one person, or custom amounts), printable receipts,
  void a payment (bounced check / chargeback) in one step, refund a credit
  balance; deposits group undeposited checks and cash into a printable slip
  (insurance checks from EOBs included); statement runs pick accounts by
  amount due (net of pending insurance), skip recently-billed ones, and print
  one page per family with aging and a remittance stub; day sheet proves
  opening A/R + activity = closing A/R and shows money received by method;
  close a day so nothing can be back-dated into it (owner can reopen, audited).
- **Reports** — production by provider, collections by source and method, A/R
  aging across all accounts, for any date range.
  **Hygiene reappointment** (Reports → Hygiene reappointment): of the hygiene
  visits in a range (finished cleaning / perio maintenance visits, or days that
  work was charted), how many patients left with their next hygiene visit
  booked by the end of the day; how many booked later (and how many days
  later) or never; by provider and by month against a 90% target. Lists each
  patient seen with no next hygiene visit on the books now (never booked, or
  booked then cancelled / missed) with recall due date, last contact and
  Book / Find time, and warns about hygiene patients in the office now who
  aren't booked yet. On the schedule, a hygiene visit's panel says whether the
  next one is booked, with a button to book it about one recall interval out.
- **Custom reports & CSV export** (Reports → Custom reports) — report on
  patients, appointments, procedures, ledger transactions, payments received,
  insurance claims or recalls: pick columns, filter (text, values, amounts,
  dates including relative periods like "last month" or "more than 30 days
  ago"), sort, and summarize any column (total, count, average, lowest,
  highest) to group by the others. Twelve ready-made reports (birthdays this
  month, not seen in 18 months, production by code, payments by method,
  claims waiting over 30 days, overdue recall…) to run or start from. Saved
  reports are shared with everyone who can see reports. Print, or download
  as CSV (Excel-ready: UTF-8, dollars as numbers, formula-looking text
  defused). Built-in reports and lists (Reports cards, hygiene
  reappointment, recall list, treatment follow-up, prescription log,
  referral sources) have Export CSV too. Each source needs the matching
  permission (ledger, schedule, chart, patients) and every download is in the
  audit log.
- **Dentrix migration** (Import data, owner only) — upload one CSV per list
  (patients, providers, insurance, fee schedule, procedures, appointments,
  ledger history *or* aging balances, recall, clinical notes); columns are
  matched automatically from common Dentrix headings and can be re-matched by
  hand with sample values shown; handles Windows-1252 / UTF-16 files, tab or
  pipe separators, MM/DD/YYYY dates, `(12.00)` negatives, C/TP/EC statuses.
  **Check** is a dry run listing every problem by row; **Import** writes it all
  in one transaction: families flattened to their guarantor, old chart numbers
  kept, providers / chairs / codes / fees created as needed (or linked to ones
  already set up), payments with their allocations in a conversion deposit,
  balance-forward aged from the conversion day, recall due dates that hold
  until the next visit, notes signed and locked as imported, books locked
  through the day before. Then **compare** with the Dentrix report totals
  (patients, appointments, A/R by bucket) and per-family balances. **Undo**
  removes everything the import made until staff start using those records.
  A synthetic sample export is in `docs/sample-dentrix-export/`. Real Dentrix
  exports vary by version and extraction method — check one column by column
  before a live conversion.
- **Sign-in & roles** — email + password (scrypt), server-side sessions you
  can revoke, 60-min idle / 12-h absolute logoff, lockout after 5 failed
  attempts, one-time passwords for new staff, forced change on first sign-in.
  **Two-step sign-in** (My account): an authenticator app code (TOTP) after
  the password, set up with a QR code; ten one-time recovery codes (stored
  hashed); a code works once, five wrong codes lock the account like wrong
  passwords; the app secret is encrypted at rest. The owner can require it
  for everyone (staff set it up at their next sign-in and can't do anything
  else first) and reset it for someone who lost their phone.
  Six roles (owner, dentist, hygienist, assistant, front desk, billing) mapped
  to permissions in `src/lib/permissions.ts`; every server action checks its
  permission, pages show "no access" and hide controls the role can't use.
- **Staff screen** — add staff, change role / provider link, reset password,
  sign out everywhere, deactivate (history kept), role-permission matrix;
  who uses two-step sign-in, require it for everyone, reset it.
- **Audit log** — every sign-in (and failed attempt), patient record view, and
  change: who, what, when; filterable screen for owners.

## Code map

| Path | What |
|---|---|
| `src/db/schema.ts` | Every table. Read the conventions at the top. |
| `src/db/seed.ts` | Demo practice. |
| `src/app/actions.ts` | All writes (server actions): validate → tenant check → mutate → audit. |
| `src/server/queries.ts` | All reads, tenant-scoped. |
| `src/lib/session.ts` | Request context (practice + actor). Auth plugs in here. |
| `src/lib/aging.ts`, `teeth.ts`, `money.ts`, `dates.ts` | Pure domain logic. |
| `src/lib/dicom.ts`, `src/lib/mounts.ts`, `src/db/image-store.ts`, `bridge/` | Imaging: DICOM reader, mount templates, image storage, bridge agent. |
| `src/lib/import/`, `src/db/importer.ts` | Data migration: field maps, normalizers, planner (pure), writer / undo / reconcile. |
| `drizzle/` | SQL migrations (`npx drizzle-kit generate` after schema changes). |

## Before a real practice uses this

Not optional. See SCOPE §4: auth and roles, licensed CDT codes, a
clearinghouse contract for claims/eligibility, a card processor, HIPAA BAAs,
encrypted backups, and Dentrix data migration.
