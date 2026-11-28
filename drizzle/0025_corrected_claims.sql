ALTER TYPE "public"."claim_status" ADD VALUE 'replaced' BEFORE 'void';--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "replaces_claim_id" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "replaces_payer_claim_number" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "resent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "resend_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "rejected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "reject_reason" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "recouped_on" date;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "recoup_remittance_id" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_replaces_claim_id_claims_id_fk" FOREIGN KEY ("replaces_claim_id") REFERENCES "public"."claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_recoup_remittance_id_remittances_id_fk" FOREIGN KEY ("recoup_remittance_id") REFERENCES "public"."remittances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claims_replaces" ON "claims" USING btree ("replaces_claim_id");