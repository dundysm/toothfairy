CREATE TYPE "public"."lab_case_status" AS ENUM('created', 'sent', 'received', 'seated', 'cancelled');--> statement-breakpoint
CREATE TABLE "lab_case_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"lab_case_id" integer NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_case_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"lab_case_id" integer NOT NULL,
	"chart_entry_id" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_cases" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"lab_id" integer NOT NULL,
	"provider_id" integer,
	"status" "lab_case_status" DEFAULT 'created' NOT NULL,
	"description" text NOT NULL,
	"shade" text,
	"material" text,
	"enclosures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"instructions" text,
	"lab_case_no" text,
	"sent_on" date,
	"due_on" date,
	"received_on" date,
	"seated_on" date,
	"cancelled_on" date,
	"shipping" text,
	"receive_note" text,
	"seat_appointment_id" integer,
	"cost_cents" integer,
	"invoice_no" text,
	"remake_of_id" integer,
	"remake_reason" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "labs" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"name" text NOT NULL,
	"contact" text,
	"phone" text,
	"email" text,
	"address" text,
	"website" text,
	"account_no" text,
	"turnaround_days" integer DEFAULT 10 NOT NULL,
	"turnarounds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lab_case_events" ADD CONSTRAINT "lab_case_events_lab_case_id_lab_cases_id_fk" FOREIGN KEY ("lab_case_id") REFERENCES "public"."lab_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_case_events" ADD CONSTRAINT "lab_case_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_case_items" ADD CONSTRAINT "lab_case_items_lab_case_id_lab_cases_id_fk" FOREIGN KEY ("lab_case_id") REFERENCES "public"."lab_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_case_items" ADD CONSTRAINT "lab_case_items_chart_entry_id_chart_entries_id_fk" FOREIGN KEY ("chart_entry_id") REFERENCES "public"."chart_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_cases" ADD CONSTRAINT "lab_cases_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_cases" ADD CONSTRAINT "lab_cases_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_cases" ADD CONSTRAINT "lab_cases_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_cases" ADD CONSTRAINT "lab_cases_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_cases" ADD CONSTRAINT "lab_cases_seat_appointment_id_appointments_id_fk" FOREIGN KEY ("seat_appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_cases" ADD CONSTRAINT "lab_cases_remake_of_id_lab_cases_id_fk" FOREIGN KEY ("remake_of_id") REFERENCES "public"."lab_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_cases" ADD CONSTRAINT "lab_cases_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labs" ADD CONSTRAINT "labs_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lab_case_events_case" ON "lab_case_events" USING btree ("lab_case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_case_items_unique" ON "lab_case_items" USING btree ("lab_case_id","chart_entry_id");--> statement-breakpoint
CREATE INDEX "lab_case_items_entry" ON "lab_case_items" USING btree ("chart_entry_id");--> statement-breakpoint
CREATE INDEX "lab_cases_practice_status" ON "lab_cases" USING btree ("practice_id","status");--> statement-breakpoint
CREATE INDEX "lab_cases_patient" ON "lab_cases" USING btree ("patient_id");