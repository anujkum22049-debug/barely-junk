CREATE TABLE "store_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"store_name" text DEFAULT 'Barely Junk' NOT NULL,
	"support_email" text DEFAULT 'Info.barelyjunk.co@gmail.com' NOT NULL,
	"support_phone" text DEFAULT '+91 8320462841' NOT NULL,
	"support_hours" text DEFAULT 'Everyday · 9:00 AM – 9:00 PM' NOT NULL,
	"delivery_fee_paise" integer DEFAULT 4000 NOT NULL,
	"free_delivery_threshold_paise" integer DEFAULT 29900 NOT NULL,
	"handling_fee_paise" integer DEFAULT 200 NOT NULL,
	"min_order_value_paise" integer DEFAULT 0 NOT NULL,
	"online_reservation_ttl_minutes" integer DEFAULT 15 NOT NULL,
	"low_stock_threshold" integer DEFAULT 10 NOT NULL,
	"estimated_dispatch_hours" integer DEFAULT 24 NOT NULL,
	"enable_online_payment" boolean DEFAULT true NOT NULL,
	"enable_cod" boolean DEFAULT true NOT NULL,
	"is_store_open" boolean DEFAULT true NOT NULL,
	"closure_notice" text DEFAULT 'We are temporarily paused for restocking. Fresh batches return shortly!' NOT NULL,
	"updated_by_email" text,
	"updated_at" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cancelled_at" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cancellation_reason" text;