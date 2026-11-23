CREATE TYPE "public"."referral_status" AS ENUM('sent', 'scheduled', 'completed', 'declined');--> statement-breakpoint
CREATE TABLE "referral_contacts" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"name" text NOT NULL,
	"practice_name" text,
	"specialty" text DEFAULT 'other' NOT NULL,
	"phone" text,
	"fax" text,
	"email" text,
	"address" text,
	"npi" text,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "referrals" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"contact_id" integer NOT NULL,
	"provider_id" integer,
	"reason" text NOT NULL,
	"teeth" text,
	"urgency" text DEFAULT 'routine' NOT NULL,
	"enclosures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "referral_status" DEFAULT 'sent' NOT NULL,
	"sent_on" date NOT NULL,
	"visit_on" date,
	"completed_on" date,
	"report" text,
	"declined_reason" text,
	"last_follow_up_on" date,
	"follow_up_note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "referral_source" text;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "referred_by_patient_id" integer;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "referred_by_contact_id" integer;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "referral_note" text;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "referral_thanked_on" date;--> statement-breakpoint
ALTER TABLE "referral_contacts" ADD CONSTRAINT "referral_contacts_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_contact_id_referral_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."referral_contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "referrals_practice_status" ON "referrals" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "referrals_patient" ON "referrals" USING btree ("patient_id");--> statement-breakpoint
ALTER TABLE "patients" ADD CONSTRAINT "patients_referred_by_patient_id_patients_id_fk" FOREIGN KEY ("referred_by_patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patients" ADD CONSTRAINT "patients_referred_by_contact_id_referral_contacts_id_fk" FOREIGN KEY ("referred_by_contact_id") REFERENCES "public"."referral_contacts"("id") ON DELETE no action ON UPDATE no action;