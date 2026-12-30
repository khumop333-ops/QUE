CREATE TYPE "public"."payment_method" AS ENUM('local_card', 'international_card', 'capitec_pay', 'ozow_eft');--> statement-breakpoint
CREATE TYPE "public"."payment_mode" AS ENUM('test', 'live');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('paystack', 'yoco');--> statement-breakpoint
CREATE TABLE "payment_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"provider" text DEFAULT 'yoco' NOT NULL,
	"checkout_id" text NOT NULL,
	"payment_id" text,
	"refund_id" text,
	"mode" "payment_mode" NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'ZAR' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_transactions_amount_valid" CHECK ("payment_transactions"."amount_cents" >= 0 AND "payment_transactions"."currency" = 'ZAR')
);
--> statement-breakpoint
DROP INDEX "webhook_events_event_id_unique_idx";--> statement-breakpoint
ALTER TABLE "webhook_events" ALTER COLUMN "provider" SET DEFAULT 'yoco';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_provider" "payment_provider";--> statement-breakpoint
-- Rows present before this migration belong to the legacy Paystack integration.
UPDATE "orders" SET "payment_provider" = 'paystack';--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "payment_provider" SET DEFAULT 'yoco';--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "payment_provider" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_mode" "payment_mode";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_method" "payment_method";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_reference" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "processor_payment_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "checkout_status" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "checkout_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_grace_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "auto_refund_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "auto_refund_initiated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "auto_refund_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "auto_refund_reason" text;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "received_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_transactions_order_checkout_unique_idx" ON "payment_transactions" USING btree ("order_id","checkout_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_transactions_provider_checkout_unique_idx" ON "payment_transactions" USING btree ("provider","checkout_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_transactions_provider_payment_unique_idx" ON "payment_transactions" USING btree ("provider","payment_id") WHERE "payment_transactions"."payment_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_transactions_provider_refund_unique_idx" ON "payment_transactions" USING btree ("provider","refund_id") WHERE "payment_transactions"."refund_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "payment_transactions_order_status_idx" ON "payment_transactions" USING btree ("order_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_payment_reference_unique_idx" ON "orders" USING btree ("payment_provider","payment_reference") WHERE "orders"."payment_reference" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_processor_payment_id_unique_idx" ON "orders" USING btree ("payment_provider","processor_payment_id") WHERE "orders"."processor_payment_id" is not null;--> statement-breakpoint
CREATE INDEX "orders_payment_grace_idx" ON "orders" USING btree ("payment_grace_until");--> statement-breakpoint
CREATE INDEX "orders_auto_refund_idx" ON "orders" USING btree ("auto_refund_requested_at") WHERE "orders"."auto_refund_requested_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_events_provider_event_unique_idx" ON "webhook_events" USING btree ("provider","event_id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_provider_fields_valid" CHECK (("orders"."payment_provider" = 'yoco'
        AND "orders"."payment_mode" IS NOT NULL
        AND "orders"."payment_method" IS NOT NULL
        AND "orders"."payment_method" IN ('local_card', 'international_card')
        AND ("orders"."status" IN ('pending', 'expired')
          OR "orders"."payment_reference" IS NOT NULL))
        OR ("orders"."payment_provider" = 'paystack'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_paid_payment_reference_valid" CHECK ("orders"."status" <> 'paid'
        OR "orders"."payment_provider" = 'paystack'
        OR ("orders"."payment_reference" IS NOT NULL
          AND "orders"."processor_payment_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_grace_valid" CHECK (("orders"."checkout_expires_at" IS NULL AND "orders"."payment_grace_until" IS NULL)
        OR ("orders"."checkout_expires_at" IS NOT NULL
          AND "orders"."payment_grace_until" IS NOT NULL
          AND "orders"."payment_grace_until" > "orders"."checkout_expires_at"));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_auto_refund_timestamps_valid" CHECK (("orders"."auto_refund_initiated_at" IS NULL
        OR "orders"."auto_refund_requested_at" IS NOT NULL)
        AND ("orders"."auto_refund_completed_at" IS NULL
          OR "orders"."auto_refund_requested_at" IS NOT NULL));