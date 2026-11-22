CREATE TYPE "public"."comm_channel" AS ENUM('sms', 'email', 'phone', 'letter', 'in_person');--> statement-breakpoint
CREATE TYPE "public"."comm_purpose" AS ENUM('appointment_reminder', 'recall_reminder', 'confirmation', 'manual');--> statement-breakpoint
CREATE TYPE "public"."comm_status" AS ENUM('queued', 'sent', 'failed', 'logged');--> statement-breakpoint
CREATE TABLE "communications" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"channel" "comm_channel" NOT NULL,
	"direction" text DEFAULT 'out' NOT NULL,
	"purpose" "comm_purpose" NOT NULL,
	"status" "comm_status" NOT NULL,
	"outcome" text,
	"appointment_id" integer,
	"recall_type_id" integer,
	"recall_due" date,
	"rule_id" integer,
	"to_address" text,
	"subject" text,
	"body" text,
	"transport" text,
	"error" text,
	"token_hash" text,
	"responded_at" timestamp with time zone,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "patient_recalls" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"recall_type_id" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"inactive_reason" text,
	"due_override" date,
	"override_set_on" date,
	"note" text,
	"assigned_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recall_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"name" text NOT NULL,
	"interval_months" integer NOT NULL,
	"codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"minutes" integer DEFAULT 60 NOT NULL,
	"reason" text,
	"auto_assign" boolean DEFAULT true NOT NULL,
	"remind" boolean DEFAULT true NOT NULL,
	"replaces_type_id" integer,
	"sort" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reminder_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"lead_hours" integer,
	"lead_days" integer,
	"channel" text DEFAULT 'preferred' NOT NULL,
	"sms_body" text NOT NULL,
	"email_subject" text NOT NULL,
	"email_body" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "recall_type_id" integer;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "contact_pref" text;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "text_ok" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "email_ok" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "reminders_run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_recall_type_id_recall_types_id_fk" FOREIGN KEY ("recall_type_id") REFERENCES "public"."recall_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_rule_id_reminder_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."reminder_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_recalls" ADD CONSTRAINT "patient_recalls_recall_type_id_recall_types_id_fk" FOREIGN KEY ("recall_type_id") REFERENCES "public"."recall_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recall_types" ADD CONSTRAINT "recall_types_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recall_types" ADD CONSTRAINT "recall_types_replaces_type_id_recall_types_id_fk" FOREIGN KEY ("replaces_type_id") REFERENCES "public"."recall_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "communications_patient" ON "communications" USING btree ("patient_id");--> statement-breakpoint
CREATE INDEX "communications_appt" ON "communications" USING btree ("appointment_id");--> statement-breakpoint
CREATE INDEX "communications_practice_at" ON "communications" USING btree ("practice_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "communications_token" ON "communications" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "patient_recalls_unique" ON "patient_recalls" USING btree ("patient_id","recall_type_id");--> statement-breakpoint
CREATE INDEX "patient_recalls_practice" ON "patient_recalls" USING btree ("practice_id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_recall_type_id_recall_types_id_fk" FOREIGN KEY ("recall_type_id") REFERENCES "public"."recall_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_patient" ON "appointments" USING btree ("patient_id");