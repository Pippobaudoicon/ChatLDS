ALTER TABLE "auth_events" ADD COLUMN "actor_type" text;--> statement-breakpoint
ALTER TABLE "auth_events" ADD COLUMN "actor_label" text;--> statement-breakpoint
ALTER TABLE "auth_events" ADD COLUMN "on_behalf_of" text;--> statement-breakpoint
ALTER TABLE "security_events" ADD COLUMN "actor_type" text;--> statement-breakpoint
ALTER TABLE "security_events" ADD COLUMN "actor_label" text;--> statement-breakpoint
ALTER TABLE "security_events" ADD COLUMN "on_behalf_of" text;