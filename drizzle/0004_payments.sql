CREATE TYPE "public"."payment_source" AS ENUM('patient', 'insurance');--> statement-breakpoint
ALTER TYPE "public"."ledger_kind" ADD VALUE 'refund';--> statement-breakpoint
CREATE TABLE "deposits" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"deposited_on" date NOT NULL,
	"total_cents" integer NOT NULL,
	"item_count" integer NOT NULL,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"source" "payment_source" NOT NULL,
	"guarantor_id" integer NOT NULL,
	"carrier_id" integer,
	"claim_id" integer,
	"method" text NOT NULL,
	"reference" text,
	"amount_cents" integer NOT NULL,
	"received_on" date NOT NULL,
	"deposit_id" integer,
	"voided_at" timestamp with time zone,
	"voided_by" integer,
	"void_reason" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "statements" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"guarantor_id" integer NOT NULL,
	"batch" text,
	"statement_date" date NOT NULL,
	"due_date" date NOT NULL,
	"period_start" date NOT NULL,
	"previous_balance_cents" integer NOT NULL,
	"balance_cents" integer NOT NULL,
	"pending_insurance_cents" integer NOT NULL,
	"amount_due_cents" integer NOT NULL,
	"aging" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"message" text,
	"method" text DEFAULT 'print' NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "payment_id" integer;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "created_by" integer;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "closed_through" date;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "statement_message" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "statement_due_days" integer DEFAULT 21 NOT NULL;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_guarantor_id_patients_id_fk" FOREIGN KEY ("guarantor_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_carrier_id_carriers_id_fk" FOREIGN KEY ("carrier_id") REFERENCES "public"."carriers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_deposit_id_deposits_id_fk" FOREIGN KEY ("deposit_id") REFERENCES "public"."deposits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements" ADD CONSTRAINT "statements_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements" ADD CONSTRAINT "statements_guarantor_id_patients_id_fk" FOREIGN KEY ("guarantor_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements" ADD CONSTRAINT "statements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_guarantor" ON "payments" USING btree ("guarantor_id");--> statement-breakpoint
CREATE INDEX "payments_undeposited" ON "payments" USING btree ("practice_id","deposit_id");--> statement-breakpoint
CREATE INDEX "statements_guarantor" ON "statements" USING btree ("guarantor_id");--> statement-breakpoint
CREATE INDEX "statements_batch" ON "statements" USING btree ("practice_id","batch");--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_payment" ON "ledger_entries" USING btree ("payment_id");--> statement-breakpoint
-- Backfill: every payment already in the ledger becomes a received-payment record with one allocation.
WITH src AS (
  SELECT l.id AS lid, nextval(pg_get_serial_sequence('payments', 'id')) AS pid, l.*
  FROM "ledger_entries" l
  WHERE l.kind IN ('payment', 'insurance_payment') AND l.reverses_id IS NULL
), ins AS (
  INSERT INTO "payments" (id, practice_id, source, guarantor_id, carrier_id, claim_id, method, reference, amount_cents, received_on, created_at)
  SELECT src.pid, src.practice_id,
    (CASE WHEN src.kind = 'payment' THEN 'patient' ELSE 'insurance' END)::payment_source,
    src.guarantor_id, c.carrier_id, src.claim_id, coalesce(src.method, 'other'), src.reference, -src.amount_cents, src.posted_on, src.created_at
  FROM src LEFT JOIN "claims" c ON c.id = src.claim_id
  RETURNING id
)
UPDATE "ledger_entries" l SET payment_id = src.pid FROM src WHERE l.id = src.lid;--> statement-breakpoint
-- reversals of those payments belong to the same payment, which is now void
UPDATE "ledger_entries" r SET payment_id = o.payment_id FROM "ledger_entries" o WHERE r.reverses_id = o.id AND o.payment_id IS NOT NULL;--> statement-breakpoint
UPDATE "payments" p SET voided_at = r.created_at, void_reason = 'Reversed'
FROM "ledger_entries" r WHERE r.payment_id = p.id AND r.reverses_id IS NOT NULL;
