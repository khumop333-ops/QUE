CREATE TYPE "public"."event_status" AS ENUM('draft', 'published', 'sold_out', 'ended', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."fee_absorbed_by" AS ENUM('buyer', 'organizer');--> statement-breakpoint
CREATE TYPE "public"."kyc_status" AS ENUM('pending', 'verified', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."ledger_status" AS ENUM('held_escrow', 'available', 'paid_out', 'refund_clawback');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('pending', 'paid', 'expired', 'refunded', 'disputed');--> statement-breakpoint
CREATE TYPE "public"."ticket_status" AS ENUM('valid', 'checked_in', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('buyer', 'organizer', 'scanner', 'admin');--> statement-breakpoint
CREATE TABLE "event_scanners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"gate_name" text,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organizer_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"venue_name" text NOT NULL,
	"address" text NOT NULL,
	"city" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"doors_open_at" timestamp with time zone,
	"status" "event_status" DEFAULT 'draft' NOT NULL,
	"poster_url" text,
	"fee_absorbed_by" "fee_absorbed_by" DEFAULT 'buyer' NOT NULL,
	"liability_accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_slug_not_blank" CHECK (char_length("events"."slug") > 0),
	CONSTRAINT "events_time_range" CHECK ("events"."starts_at" < "events"."ends_at")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"tier_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_cents" integer NOT NULL,
	CONSTRAINT "order_items_quantity_and_price_valid" CHECK ("order_items"."quantity" > 0 AND "order_items"."unit_price_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_number" text NOT NULL,
	"event_id" uuid NOT NULL,
	"buyer_id" uuid,
	"buyer_name" text NOT NULL,
	"buyer_email" text NOT NULL,
	"buyer_phone" text NOT NULL,
	"status" "order_status" DEFAULT 'pending' NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"booking_fee_cents" integer NOT NULL,
	"gateway_fee_estimate_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"paystack_reference" text,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_amounts_nonnegative" CHECK ("orders"."subtotal_cents" >= 0
        AND "orders"."booking_fee_cents" >= 0
        AND "orders"."gateway_fee_estimate_cents" >= 0
        AND "orders"."total_cents" >= 0),
	CONSTRAINT "orders_buyer_phone_sa_format" CHECK ("orders"."buyer_phone" ~ '^\+27[1-9][0-9]{8}$'),
	CONSTRAINT "orders_buyer_email_not_blank" CHECK (char_length("orders"."buyer_email") > 0)
);
--> statement-breakpoint
CREATE TABLE "organizers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"business_name" text NOT NULL,
	"registration_number" text,
	"kyc_status" "kyc_status" DEFAULT 'pending' NOT NULL,
	"bank_name" text NOT NULL,
	"bank_account_masked" text NOT NULL,
	"bank_recipient_code" text,
	"payout_balance_cents" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizers_payout_balance_nonnegative" CHECK ("organizers"."payout_balance_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payout_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organizer_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"gross_cents" integer NOT NULL,
	"platform_fee_cents" integer NOT NULL,
	"net_organizer_cents" integer NOT NULL,
	"status" "ledger_status" DEFAULT 'held_escrow' NOT NULL,
	"release_at" timestamp with time zone NOT NULL,
	"paid_out_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_ledger_amounts_nonnegative" CHECK ("payout_ledger"."gross_cents" >= 0
        AND "payout_ledger"."platform_fee_cents" >= 0
        AND "payout_ledger"."net_organizer_cents" >= 0),
	CONSTRAINT "payout_ledger_paid_out_timestamp" CHECK ("payout_ledger"."status" <> 'paid_out' OR "payout_ledger"."paid_out_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "ticket_tiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"price_cents" integer NOT NULL,
	"total_quantity" integer NOT NULL,
	"available_quantity" integer NOT NULL,
	"reserved_quantity" integer DEFAULT 0 NOT NULL,
	"sold_quantity" integer DEFAULT 0 NOT NULL,
	"max_per_order" integer DEFAULT 10 NOT NULL,
	"sales_start" timestamp with time zone,
	"sales_end" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "ticket_tiers_quantity_integrity" CHECK ("ticket_tiers"."available_quantity" >= 0
        AND "ticket_tiers"."reserved_quantity" >= 0
        AND "ticket_tiers"."sold_quantity" >= 0
        AND "ticket_tiers"."total_quantity" >= 0
        AND "ticket_tiers"."available_quantity" + "ticket_tiers"."reserved_quantity" + "ticket_tiers"."sold_quantity" = "ticket_tiers"."total_quantity"),
	CONSTRAINT "ticket_tiers_price_and_limit_valid" CHECK ("ticket_tiers"."price_cents" >= 0 AND "ticket_tiers"."max_per_order" > 0),
	CONSTRAINT "ticket_tiers_sales_window_valid" CHECK ("ticket_tiers"."sales_start" IS NULL
        OR "ticket_tiers"."sales_end" IS NULL
        OR "ticket_tiers"."sales_start" < "ticket_tiers"."sales_end")
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid,
	"tier_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"holder_name" text NOT NULL,
	"holder_email" text,
	"holder_phone" text,
	"qr_token" text NOT NULL,
	"qr_hash" text NOT NULL,
	"status" "ticket_status" DEFAULT 'valid' NOT NULL,
	"is_comp" boolean DEFAULT false NOT NULL,
	"checked_in_at" timestamp with time zone,
	"checked_in_by" uuid,
	"check_in_gate" text,
	"synced_from_offline" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_qr_token_not_blank" CHECK (char_length("tickets"."qr_token") > 0),
	CONSTRAINT "tickets_qr_hash_sha256_hex" CHECK ("tickets"."qr_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "tickets_holder_phone_sa_format" CHECK ("tickets"."holder_phone" IS NULL OR "tickets"."holder_phone" ~ '^\+27[1-9][0-9]{8}$'),
	CONSTRAINT "tickets_check_in_state" CHECK (("tickets"."status" = 'valid' AND "tickets"."checked_in_at" IS NULL)
        OR ("tickets"."status" = 'checked_in' AND "tickets"."checked_in_at" IS NOT NULL)
        OR ("tickets"."status" = 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "user_role" DEFAULT 'buyer' NOT NULL,
	"popia_consent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_phone_sa_format" CHECK ("users"."phone" ~ '^\+27[1-9][0-9]{8}$'),
	CONSTRAINT "users_email_not_blank" CHECK (char_length("users"."email") > 0)
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text DEFAULT 'paystack' NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "event_scanners" ADD CONSTRAINT "event_scanners_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_scanners" ADD CONSTRAINT "event_scanners_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_organizer_id_organizers_id_fk" FOREIGN KEY ("organizer_id") REFERENCES "public"."organizers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_tier_id_ticket_tiers_id_fk" FOREIGN KEY ("tier_id") REFERENCES "public"."ticket_tiers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_ledger" ADD CONSTRAINT "payout_ledger_organizer_id_organizers_id_fk" FOREIGN KEY ("organizer_id") REFERENCES "public"."organizers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_ledger" ADD CONSTRAINT "payout_ledger_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_ledger" ADD CONSTRAINT "payout_ledger_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_tiers" ADD CONSTRAINT "ticket_tiers_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_tier_id_ticket_tiers_id_fk" FOREIGN KEY ("tier_id") REFERENCES "public"."ticket_tiers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_checked_in_by_users_id_fk" FOREIGN KEY ("checked_in_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_scanners_event_user_unique_idx" ON "event_scanners" USING btree ("event_id","user_id");--> statement-breakpoint
CREATE INDEX "event_scanners_user_idx" ON "event_scanners" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "event_scanners_event_active_idx" ON "event_scanners" USING btree ("event_id","active");--> statement-breakpoint
CREATE UNIQUE INDEX "events_slug_unique_idx" ON "events" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "events_organizer_idx" ON "events" USING btree ("organizer_id");--> statement-breakpoint
CREATE INDEX "events_status_starts_idx" ON "events" USING btree ("status","starts_at");--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_items_tier_idx" ON "order_items" USING btree ("tier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_order_number_unique_idx" ON "orders" USING btree ("order_number");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_idempotency_key_unique_idx" ON "orders" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_paystack_reference_unique_idx" ON "orders" USING btree ("paystack_reference");--> statement-breakpoint
CREATE INDEX "orders_status_expires_idx" ON "orders" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "orders_event_idx" ON "orders" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "orders_buyer_idx" ON "orders" USING btree ("buyer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organizers_user_unique_idx" ON "organizers" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "organizers_kyc_status_idx" ON "organizers" USING btree ("kyc_status");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_ledger_order_unique_idx" ON "payout_ledger" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "payout_ledger_organizer_status_idx" ON "payout_ledger" USING btree ("organizer_id","status");--> statement-breakpoint
CREATE INDEX "payout_ledger_release_idx" ON "payout_ledger" USING btree ("status","release_at");--> statement-breakpoint
CREATE INDEX "payout_ledger_event_idx" ON "payout_ledger" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "ticket_tiers_event_idx" ON "ticket_tiers" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "ticket_tiers_sales_window_idx" ON "ticket_tiers" USING btree ("event_id","sales_start","sales_end");--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_qr_token_unique_idx" ON "tickets" USING btree ("qr_token");--> statement-breakpoint
CREATE UNIQUE INDEX "tickets_qr_hash_unique_idx" ON "tickets" USING btree ("qr_hash");--> statement-breakpoint
CREATE INDEX "tickets_event_status_idx" ON "tickets" USING btree ("event_id","status");--> statement-breakpoint
CREATE INDEX "tickets_order_idx" ON "tickets" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "tickets_tier_idx" ON "tickets" USING btree ("tier_id");--> statement-breakpoint
CREATE INDEX "tickets_checked_in_by_idx" ON "tickets" USING btree ("checked_in_by");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique_idx" ON "users" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_events_event_id_unique_idx" ON "webhook_events" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "webhook_events_processed_idx" ON "webhook_events" USING btree ("processed_at");