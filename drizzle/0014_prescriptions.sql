CREATE TYPE "public"."rx_schedule" AS ENUM('II', 'III', 'IV', 'V');--> statement-breakpoint
CREATE TABLE "prescriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"provider_id" integer NOT NULL,
	"template_id" integer,
	"drug" text NOT NULL,
	"strength" text,
	"form" text,
	"quantity" integer NOT NULL,
	"sig" text NOT NULL,
	"refills" integer DEFAULT 0 NOT NULL,
	"schedule" "rx_schedule",
	"dispense_as_written" boolean DEFAULT false NOT NULL,
	"note" text,
	"written_on" date NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"print_count" integer DEFAULT 0 NOT NULL,
	"last_printed_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"voided_by" integer,
	"void_reason" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rx_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"category" text DEFAULT 'Other' NOT NULL,
	"drug" text NOT NULL,
	"strength" text,
	"form" text,
	"quantity" integer NOT NULL,
	"sig" text NOT NULL,
	"refills" integer DEFAULT 0 NOT NULL,
	"schedule" "rx_schedule",
	"dispense_as_written" boolean DEFAULT false NOT NULL,
	"note" text,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "dea" text;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "license" text;--> statement-breakpoint
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_template_id_rx_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."rx_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rx_templates" ADD CONSTRAINT "rx_templates_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prescriptions_patient" ON "prescriptions" USING btree ("patient_id");--> statement-breakpoint
CREATE INDEX "prescriptions_day" ON "prescriptions" USING btree ("practice_id","written_on");