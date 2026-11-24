ALTER TYPE "public"."comm_purpose" ADD VALUE 'payment_receipt';--> statement-breakpoint
CREATE TABLE "online_payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"guarantor_id" integer NOT NULL,
	"statement_id" integer,
	"amount_cents" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"processor" text NOT NULL,
	"session_id" text,
	"processor_payment_id" text,
	"card_brand" text,
	"card_last4" text,
	"success_url" text NOT NULL,
	"cancel_url" text NOT NULL,
	"payment_id" integer,
	"payer_ip" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	CONSTRAINT "online_payments_session_id_unique" UNIQUE("session_id")
);
--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "statement_by_text" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "online_payments_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "payments_account_id" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "texted_to" text;--> statement-breakpoint
ALTER TABLE "online_payments" ADD CONSTRAINT "online_payments_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_payments" ADD CONSTRAINT "online_payments_guarantor_id_patients_id_fk" FOREIGN KEY ("guarantor_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_payments" ADD CONSTRAINT "online_payments_statement_id_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "online_payments" ADD CONSTRAINT "online_payments_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "online_payments_guarantor" ON "online_payments" USING btree ("guarantor_id");--> statement-breakpoint
CREATE INDEX "online_payments_practice_at" ON "online_payments" USING btree ("practice_id","created_at");