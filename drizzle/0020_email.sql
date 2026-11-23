ALTER TYPE "public"."comm_purpose" ADD VALUE 'statement';--> statement-breakpoint
CREATE TABLE "email_suppressions" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"email" text NOT NULL,
	"reason" text NOT NULL,
	"detail" text,
	"communication_id" integer,
	"consent_off_patient_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "communications" ADD COLUMN "unsubscribe_hash" text;--> statement-breakpoint
ALTER TABLE "patients" ADD COLUMN "statement_by_email" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "email_from_name" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "email_from_address" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "email_reply_to" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "emailed_to" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "view_token_hash" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "view_session_hash" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "view_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "view_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "viewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_suppressions" ADD CONSTRAINT "email_suppressions_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_suppressions" ADD CONSTRAINT "email_suppressions_communication_id_communications_id_fk" FOREIGN KEY ("communication_id") REFERENCES "public"."communications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_suppressions" ADD CONSTRAINT "email_suppressions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_suppressions_email" ON "email_suppressions" USING btree ("practice_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "communications_unsubscribe" ON "communications" USING btree ("unsubscribe_hash");--> statement-breakpoint
ALTER TABLE "statements" ADD CONSTRAINT "statements_view_token_hash_unique" UNIQUE("view_token_hash");