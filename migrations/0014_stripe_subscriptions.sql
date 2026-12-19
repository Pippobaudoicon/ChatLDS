CREATE TABLE "rag_stripe_subscriptions" (
	"subscription_id" text PRIMARY KEY NOT NULL,
	"clerk_user_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"status" text NOT NULL,
	"current_period_end" timestamp with time zone NOT NULL,
	"cancel_at_period_end" boolean NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "rag_stripe_subscriptions_user_idx" ON "rag_stripe_subscriptions" USING btree ("clerk_user_id");