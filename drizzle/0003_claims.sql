CREATE TYPE "public"."claim_kind" AS ENUM('claim', 'predetermination');--> statement-breakpoint
CREATE TYPE "public"."claim_status" AS ENUM('draft', 'sent', 'accepted', 'paid', 'denied', 'received', 'void');--> statement-breakpoint
CREATE TABLE "claim_lines" (
	"id" serial PRIMARY KEY NOT NULL,
	"claim_id" integer NOT NULL,
	"chart_entry_id" integer NOT NULL,
	"procedure_code_id" integer NOT NULL,
	"code" text NOT NULL,
	"description" text NOT NULL,
	"tooth" text,
	"surfaces" text,
	"area" text,
	"service_date" date,
	"fee_cents" integer NOT NULL,
	"expected_cents" integer DEFAULT 0 NOT NULL,
	"paid_cents" integer,
	"writeoff_cents" integer,
	"deductible_cents" integer,
	"denial_reason" text,
	"approved_cents" integer,
	"prior_paid_cents" integer
);
--> statement-breakpoint
CREATE TABLE "claims" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"kind" "claim_kind" DEFAULT 'claim' NOT NULL,
	"status" "claim_status" DEFAULT 'draft' NOT NULL,
	"ordinal" integer DEFAULT 1 NOT NULL,
	"patient_insurance_id" integer,
	"plan_id" integer NOT NULL,
	"carrier_id" integer NOT NULL,
	"provider_id" integer,
	"primary_claim_id" integer,
	"treatment_plan_id" integer,
	"send_method" text,
	"payer_claim_number" text,
	"sent_at" timestamp with time zone,
	"paid_on" date,
	"payment_reference" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "claim_id" integer;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "billing_name" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "tax_id" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "npi" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "address1" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "zip" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "submitter_id" text;--> statement-breakpoint
ALTER TABLE "claim_lines" ADD CONSTRAINT "claim_lines_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_lines" ADD CONSTRAINT "claim_lines_chart_entry_id_chart_entries_id_fk" FOREIGN KEY ("chart_entry_id") REFERENCES "public"."chart_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_lines" ADD CONSTRAINT "claim_lines_procedure_code_id_procedure_codes_id_fk" FOREIGN KEY ("procedure_code_id") REFERENCES "public"."procedure_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_patient_insurance_id_patient_insurance_id_fk" FOREIGN KEY ("patient_insurance_id") REFERENCES "public"."patient_insurance"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_plan_id_insurance_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."insurance_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_carrier_id_carriers_id_fk" FOREIGN KEY ("carrier_id") REFERENCES "public"."carriers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_primary_claim_id_claims_id_fk" FOREIGN KEY ("primary_claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_treatment_plan_id_treatment_plans_id_fk" FOREIGN KEY ("treatment_plan_id") REFERENCES "public"."treatment_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claim_lines_claim" ON "claim_lines" USING btree ("claim_id");--> statement-breakpoint
CREATE INDEX "claim_lines_entry" ON "claim_lines" USING btree ("chart_entry_id");--> statement-breakpoint
CREATE INDEX "claims_practice_status" ON "claims" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "claims_patient" ON "claims" USING btree ("patient_id");--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;