ALTER TABLE "chart_entries" ADD COLUMN "ins_estimate_cents" integer;--> statement-breakpoint
ALTER TABLE "chart_entries" ADD COLUMN "ded_applied_cents" integer;--> statement-breakpoint
ALTER TABLE "insurance_plans" ADD COLUMN "plan_name" text;--> statement-breakpoint
ALTER TABLE "insurance_plans" ADD COLUMN "deductible_exempt" jsonb DEFAULT '["diagnostic","preventive"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "patient_insurance" ADD COLUMN "prior_used_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "patient_insurance" ADD COLUMN "prior_deductible_met_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "patient_insurance" ADD COLUMN "prior_year" integer;--> statement-breakpoint
ALTER TABLE "patient_insurance" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "treatment_plans" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "treatment_plans" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "treatment_plans" ADD COLUMN "signed_name" text;--> statement-breakpoint
ALTER TABLE "treatment_plans" ADD COLUMN "signature" text;--> statement-breakpoint
ALTER TABLE "treatment_plans" ADD COLUMN "accepted_estimate" jsonb;--> statement-breakpoint
ALTER TABLE "treatment_plans" ADD COLUMN "witness_user_id" integer;--> statement-breakpoint
ALTER TABLE "treatment_plans" ADD CONSTRAINT "treatment_plans_witness_user_id_users_id_fk" FOREIGN KEY ("witness_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;