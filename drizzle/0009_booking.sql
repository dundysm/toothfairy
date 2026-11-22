CREATE TABLE "booking_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"minutes" integer NOT NULL,
	"audience" text DEFAULT 'both' NOT NULL,
	"provider_kind" text DEFAULT 'any' NOT NULL,
	"provider_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"operatory_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"recall_type_id" integer,
	"reason" text,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "online_bookings" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"booking_type_id" integer NOT NULL,
	"appointment_id" integer,
	"patient_id" integer,
	"status" text NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	"match" text NOT NULL,
	"said_new_patient" boolean NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"birth_date" date NOT NULL,
	"phone" text,
	"email" text,
	"text_ok" boolean DEFAULT false NOT NULL,
	"notes" text,
	"insurance_carrier" text,
	"insurance_member_id" text,
	"token_hash" text NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" integer,
	"decline_reason" text
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "source" text DEFAULT 'staff' NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "pending_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "hours" jsonb;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "closed_dates" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "booking_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "booking_slug" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "booking_auto_confirm" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "booking_lead_hours" integer DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "booking_horizon_days" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "booking_message" text;--> statement-breakpoint
ALTER TABLE "booking_types" ADD CONSTRAINT "booking_types_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_types" ADD CONSTRAINT "booking_types_recall_type_id_recall_types_id_fk" FOREIGN KEY ("recall_type_id") REFERENCES "public"."recall_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_bookings" ADD CONSTRAINT "online_bookings_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_bookings" ADD CONSTRAINT "online_bookings_booking_type_id_booking_types_id_fk" FOREIGN KEY ("booking_type_id") REFERENCES "public"."booking_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_bookings" ADD CONSTRAINT "online_bookings_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_bookings" ADD CONSTRAINT "online_bookings_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_bookings" ADD CONSTRAINT "online_bookings_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "online_bookings_practice" ON "online_bookings" USING btree ("practice_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "online_bookings_token" ON "online_bookings" USING btree ("token_hash");--> statement-breakpoint
ALTER TABLE "practices" ADD CONSTRAINT "practices_booking_slug_unique" UNIQUE("booking_slug");