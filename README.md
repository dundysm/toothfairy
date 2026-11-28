<p align="center">
  <img src="site/logo.png" alt="Toothfairy" width="160">
</p>

<h1 align="center">Toothfairy</h1>

<p align="center">
  <b>Dental practice management, built to replace Dentrix end to end.</b><br>
  Scheduling · charting · perio · imaging · treatment plans · ledger and billing · insurance claims and ERAs · texting · reports
</p>

<p align="center">
  <a href="https://dundysm.github.io/toothfairy/">Website</a> ·
  <a href="#try-it-in-three-commands">Try it</a> ·
  <a href="docs/FEATURES.md">Everything it does</a> ·
  <a href="https://github.com/dundysm/toothfairy/issues/new?template=alpha-feedback.md">Send feedback</a>
</p>

> **Alpha.** Toothfairy is ready to try, not ready to run a practice. Use the
> built-in demo practice or made-up data only — never real patient information.

![The day schedule: four chairs, provider hours and daily production goals](site/screenshots/schedule.png)

## Try it in three commands

You need [Node.js](https://nodejs.org) 20.9 or newer and Git. No database to
install: Toothfairy runs Postgres inside the app (PGlite) and loads a demo
practice the first time you open it.

```bash
git clone https://github.com/dundysm/toothfairy.git
cd toothfairy
npm install
npm run dev -- --port 3100
```

Open <http://localhost:3100> and sign in. The first page takes a little longer
while it sets up the demo practice: four chairs, four providers, about 25
patients in families, a week of appointments, history, balances, claims, X-rays
and perio charts.

| Sign in as | Email | Can do |
|---|---|---|
| Owner | `owner@demo.test` | Everything, including staff, settings and the audit log |
| Dentist | `dentist@demo.test` | Clinical work, signs notes, prescriptions, reports |
| Hygienist | `hygienist@demo.test` | Clinical work including perio, signs notes, views the ledger |
| Front desk | `frontdesk@demo.test` | Schedule, patients, payments; chart is view-only |
| Billing | `billing@demo.test` | Ledger, refunds, deposits, statements, claims, closing the day |

Every demo account uses the password `demo-toothfairy-2026`. It exists only in
the demo data (`src/db/seed.ts`).

**Start over:** stop the server (Ctrl+C), delete the `.data` folder, and start
it again.

## A ten-minute tour

1. **Schedule** — drag an appointment to another chair or time, click an empty
   slot to book, or use **Find a time**. Switch to **Week**.
2. **Patients → Aisha Patel** — the medical alert, the **Chart** (click a
   tooth, pick surfaces and a procedure), the **Perio** chart compared exam to
   exam, and the full-mouth X-ray series under **Imaging**.
3. **Patients → Lena Garcia → Treatment plans** — insurance estimates line by
   line; **Present / print**, then **Accept & sign**.
4. **Complete a procedure** from the chart: the charge lands on the family
   **Ledger**; take a payment and split it across the family.
5. **Claims** — bill the completed work, check it, mark it sent, then
   **ERAs → Make a test ERA** to watch an insurance payment post itself.
   Try **Correct claim** on a paid one.
6. **Messages** — reply to a patient text; **Simulate reply** plays the
   patient's side.
7. **Reports** — production, collections, A/R, scheduled vs. actual, and the
   custom report builder with CSV export.
8. The public **online booking** page patients would see:
   <http://localhost:3100/book/demo-family-dental>.

## What's inside

<table>
  <tr>
    <td width="50%"><img src="site/screenshots/chart.png" alt="Odontogram chart with a treatment-planned filling"><br><b>Chart</b> — odontogram with surfaces, conditions, existing work and planned treatment.</td>
    <td width="50%"><img src="site/screenshots/perio.png" alt="Six-point perio chart with bleeding points and graphs"><br><b>Perio</b> — six sites per tooth, bleeding, recession, furcation, mobility, exam-to-exam.</td>
  </tr>
  <tr>
    <td><img src="site/screenshots/imaging.png" alt="Full-mouth X-ray series mount"><br><b>Imaging</b> — full-mouth series and bitewing mounts, DICOM, a bridge to your imaging software.</td>
    <td><img src="site/screenshots/treatment-plan.png" alt="Treatment plan with insurance estimates"><br><b>Treatment plans</b> — phases, alternates, insurance estimates, signatures, pre-authorizations.</td>
  </tr>
  <tr>
    <td><img src="site/screenshots/era.png" alt="ERA review with posted and held claims"><br><b>Insurance</b> — claim checker, 837D files, EOB and ERA (835) auto-posting, corrected claims.</td>
    <td><img src="site/screenshots/reports.png" alt="Reports dashboard"><br><b>Reports</b> — production, collections, A/R, goals, hygiene reappointment, custom reports.</td>
  </tr>
</table>

| Area | What's built |
|---|---|
| Front desk | Day / week schedule by chair or provider, provider hours and time off, Find a time, ASAP list, online booking, intake forms, recall and reminders, two-way texting, email |
| Clinical | Odontogram chart, perio chart, clinical notes with templates and signing, imaging with mounts and DICOM, prescriptions with safety checks, lab cases, referrals, documents |
| Treatment | Treatment plans with phases and alternates, insurance estimates, e-signature, case acceptance follow-up |
| Billing | Family ledger, payments split across the family, deposits, statements (print, email, text-to-pay), payment plans, finance charges, collections, end-of-day close |
| Insurance | Coverage and benefits, claims with a checker, 837D export, secondary claims, pre-authorizations, EOB posting, ERA auto-posting, corrected claims |
| Practice | Roles and per-action permissions, two-step sign-in, audit log, Dentrix data import, reports and CSV export |

The full list, module by module, is in [docs/FEATURES.md](docs/FEATURES.md).
What's still missing (clearinghouse connection, eligibility checks, patient
portal, e-prescribing, multiple locations…) is tracked in
[docs/SCOPE.md](docs/SCOPE.md).

## For alpha testers

- **Demo data only.** The safeguards a practice needs for real patient
  information (hosted encrypted backups, signed agreements with every
  provider, a security review) aren't in place yet.
- **Texts, emails and card payments don't leave your computer.** They go to a
  development outbox and a test checkout page, so you can try them safely.
- **Tell us what you find.** Open an
  [issue](https://github.com/dundysm/toothfairy/issues/new?template=alpha-feedback.md):
  what you tried, what you expected, what happened, and a screenshot if you
  can. "This is how Dentrix does it and why it matters" is especially useful.

## For developers

```bash
npm test          # unit tests + a fresh-install test (migrate, seed, invariants)
npm run lint
npx tsc --noEmit
```

Built with Next.js 16 (App Router, Cache Components, server actions), React 19,
Drizzle ORM, PGlite in development and PostgreSQL in production, Zod, Tailwind
CSS 4 and Vitest.

| Path | What |
|---|---|
| `src/db/schema.ts` | Every table; conventions at the top. Multi-tenant by `practice_id`. |
| `src/db/seed.ts` | The demo practice. |
| `src/app/*-actions.ts` | Writes (server actions): validate → tenant check → change → audit. |
| `src/server/`, `src/db/` | Reads and database logic, tenant-scoped. |
| `src/lib/` | Pure domain logic: estimates, X12 837D / 835, perio, recall, payment plans… |
| `drizzle/` | SQL migrations (`npx drizzle-kit generate` after schema changes). |
| `bridge/` | The imaging bridge agent that runs next to imaging software. |

Running it anywhere other than a laptop (Postgres, texting, email, card
payments, reminders, two-step sign-in keys): see
[docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## License

Copyright © 2026 Dundy Pasupuleti. All rights reserved. You may run it locally to
evaluate it and send feedback; anything else needs permission. See
[LICENSE](LICENSE).

CDT procedure codes are © American Dental Association. The demo uses a handful
of codes with its own short descriptions; a production install must load the
licensed code set.
