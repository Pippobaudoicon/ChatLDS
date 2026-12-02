CREATE TABLE "rag_play_subscriptions" (
	"purchase_token" text PRIMARY KEY NOT NULL,
	"clerk_user_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"product_id" text NOT NULL,
	"base_plan_id" text,
	"state" text NOT NULL,
	"expires_at" timestamp with time zone,
	"entitled_until" timestamp with time zone,
	"auto_renewing" boolean DEFAULT false NOT NULL,
	"acknowledged" boolean DEFAULT false NOT NULL,
	"replaced_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "rag_play_subscriptions_user_idx" ON "rag_play_subscriptions" USING btree ("clerk_user_id");--> statement-breakpoint
CREATE INDEX "rag_play_subscriptions_hash_idx" ON "rag_play_subscriptions" USING btree ("account_hash");