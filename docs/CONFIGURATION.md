# Configuration

What to set when Toothfairy runs somewhere other than a developer laptop. None of this is needed to try the demo.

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
