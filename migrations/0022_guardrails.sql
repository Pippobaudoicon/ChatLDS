CREATE TABLE "guardrails" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text,
	"prompt" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
