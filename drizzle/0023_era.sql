CREATE TABLE "remittances" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"file_name" text NOT NULL,
	"hash" text NOT NULL,
	"payer_name" text,
	"payer_id" text,
	"trace_number" text,
	"method" text,
	"payment_cents" integer NOT NULL,
	"payment_date" date,
	"claim_count" integer NOT NULL,
	"data" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"uploaded_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "remittance_id" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "remittance_id" integer;--> statement-breakpoint
ALTER TABLE "remittances" ADD CONSTRAINT "remittances_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remittances" ADD CONSTRAINT "remittances_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "remittances_hash" ON "remittances" USING btree ("practice_id","hash");--> statement-breakpoint
CREATE INDEX "remittances_practice" ON "remittances" USING btree ("practice_id","created_at");--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_remittance_id_remittances_id_fk" FOREIGN KEY ("remittance_id") REFERENCES "public"."remittances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_remittance_id_remittances_id_fk" FOREIGN KEY ("remittance_id") REFERENCES "public"."remittances"("id") ON DELETE no action ON UPDATE no action;