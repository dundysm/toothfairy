CREATE TYPE "public"."collection_stage" AS ENUM('working', 'final_notice', 'agency', 'closed');--> statement-breakpoint
CREATE TYPE "public"."plan_frequency" AS ENUM('monthly', 'biweekly', 'weekly');--> statement-breakpoint
CREATE TYPE "public"."plan_status" AS ENUM('active', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "collection_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"guarantor_id" integer NOT NULL,
	"stage" "collection_stage" DEFAULT 'working' NOT NULL,
	"next_action_on" date,
	"promise_cents" integer,
	"promise_on" date,
	"promise_made_on" date,
	"final_notice_on" date,
	"agency_name" text,
	"sent_to_agency_on" date,
	"written_off_cents" integer DEFAULT 0 NOT NULL,
	"hold_statements" boolean DEFAULT false NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collection_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"account_id" integer NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"letter" text,
	"amount_cents" integer,
	"on_date" date,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_charge_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"period" text NOT NULL,
	"run_on" date NOT NULL,
	"apr_bps" integer NOT NULL,
	"after_days" integer NOT NULL,
	"count" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_plans" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"guarantor_id" integer NOT NULL,
	"status" "plan_status" DEFAULT 'active' NOT NULL,
	"principal_cents" integer NOT NULL,
	"apr_bps" integer DEFAULT 0 NOT NULL,
	"installment_cents" integer NOT NULL,
	"installments" integer NOT NULL,
	"frequency" "plan_frequency" DEFAULT 'monthly' NOT NULL,
	"started_on" date NOT NULL,
	"first_due_on" date NOT NULL,
	"late_fee_cents" integer DEFAULT 0 NOT NULL,
	"grace_days" integer DEFAULT 10 NOT NULL,
	"note" text,
	"disclosure" jsonb NOT NULL,
	"signed_name" text,
	"signature" text,
	"signed_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" integer,
	"end_reason" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "payment_plan_id" integer;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "charge_key" text;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "charge_run_id" integer;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "no_finance_charges" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "payment_plan_id" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "plan_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "finance_charges_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "finance_apr_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "finance_after_days" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "finance_min_balance_cents" integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "finance_min_charge_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "collection_after_days" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "collection_min_cents" integer DEFAULT 2500 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "collection_letters" jsonb;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "plan" jsonb;--> statement-breakpoint
ALTER TABLE "collection_accounts" ADD CONSTRAINT "collection_accounts_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_accounts" ADD CONSTRAINT "collection_accounts_guarantor_id_patients_id_fk" FOREIGN KEY ("guarantor_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_accounts" ADD CONSTRAINT "collection_accounts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_events" ADD CONSTRAINT "collection_events_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_events" ADD CONSTRAINT "collection_events_account_id_collection_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."collection_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_events" ADD CONSTRAINT "collection_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_charge_runs" ADD CONSTRAINT "finance_charge_runs_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_charge_runs" ADD CONSTRAINT "finance_charge_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_guarantor_id_patients_id_fk" FOREIGN KEY ("guarantor_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "collection_accounts_guarantor" ON "collection_accounts" USING btree ("practice_id","guarantor_id");--> statement-breakpoint
CREATE INDEX "collection_events_account" ON "collection_events" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "payment_plans_guarantor" ON "payment_plans" USING btree ("guarantor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_plans_one_active" ON "payment_plans" USING btree ("guarantor_id") WHERE status = 'active';--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_plan_id_payment_plans_id_fk" FOREIGN KEY ("payment_plan_id") REFERENCES "public"."payment_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_charge_run_id_finance_charge_runs_id_fk" FOREIGN KEY ("charge_run_id") REFERENCES "public"."finance_charge_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_payment_plan_id_payment_plans_id_fk" FOREIGN KEY ("payment_plan_id") REFERENCES "public"."payment_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_charge_key" ON "ledger_entries" USING btree ("guarantor_id","charge_key") WHERE charge_key is not null and reverses_id is null;