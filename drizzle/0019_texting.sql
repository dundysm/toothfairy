ALTER TYPE "public"."comm_purpose" ADD VALUE 'patient_text';--> statement-breakpoint
ALTER TYPE "public"."comm_purpose" ADD VALUE 'auto_reply';--> statement-breakpoint
ALTER TYPE "public"."comm_status" ADD VALUE 'delivered';--> statement-breakpoint
ALTER TYPE "public"."comm_status" ADD VALUE 'received';--> statement-breakpoint
CREATE TABLE "sms_conversations" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"phone" text NOT NULL,
	"patient_id" integer,
	"status" text DEFAULT 'open' NOT NULL,
	"unread" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"opted_out_at" timestamp with time zone,
	"opt_out_keyword" text,
	"opt_out_patient_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"auto_reply_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "communications" ALTER COLUMN "patient_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "communications" ADD COLUMN "from_address" text;--> statement-breakpoint
ALTER TABLE "communications" ADD COLUMN "conversation_id" integer;--> statement-breakpoint
ALTER TABLE "communications" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "communications" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "sms_number" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "sms_after_hours_reply" text;--> statement-breakpoint
ALTER TABLE "practices" ADD COLUMN "sms_quick_replies" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "sms_conversations" ADD CONSTRAINT "sms_conversations_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_conversations" ADD CONSTRAINT "sms_conversations_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sms_conversations_phone" ON "sms_conversations" USING btree ("practice_id","phone");--> statement-breakpoint
CREATE INDEX "sms_conversations_recent" ON "sms_conversations" USING btree ("practice_id","last_message_at");--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_conversation_id_sms_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."sms_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "communications_external" ON "communications" USING btree ("external_id");--> statement-breakpoint
CREATE INDEX "communications_conversation" ON "communications" USING btree ("conversation_id","created_at");--> statement-breakpoint
INSERT INTO "sms_conversations" ("practice_id", "phone", "patient_id", "status", "last_message_at", "created_at")
SELECT "practice_id", "to_address", (array_agg("patient_id" ORDER BY "created_at" DESC))[1], 'done', max("created_at"), min("created_at")
FROM "communications" WHERE "channel" = 'sms' AND "direction" = 'out' AND "to_address" IS NOT NULL
GROUP BY "practice_id", "to_address";--> statement-breakpoint
UPDATE "communications" c SET "conversation_id" = sc."id"
FROM "sms_conversations" sc
WHERE c."channel" = 'sms' AND c."direction" = 'out' AND sc."practice_id" = c."practice_id" AND sc."phone" = c."to_address";
