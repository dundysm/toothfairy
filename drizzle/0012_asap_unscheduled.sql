ALTER TYPE "public"."comm_purpose" ADD VALUE 'treatment_followup';--> statement-breakpoint
ALTER TYPE "public"."comm_purpose" ADD VALUE 'asap_offer';--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "asap" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "asap_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "asap_note" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "asap_prefs" jsonb;--> statement-breakpoint
CREATE INDEX "chart_entries_appt" ON "chart_entries" USING btree ("appointment_id");