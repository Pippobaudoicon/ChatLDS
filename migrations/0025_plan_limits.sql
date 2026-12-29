CREATE TABLE "plan_limits" (
	"plan" text PRIMARY KEY NOT NULL,
	"chat_requests" integer NOT NULL,
	"search_requests" integer NOT NULL,
	"max_sources" integer
);
--> statement-breakpoint
INSERT INTO "plan_limits" ("plan", "chat_requests", "search_requests", "max_sources") VALUES
	('guest', 5, 60, NULL),
	('free', 40, 60, 10),
	('pro', 200, 300, 30)
ON CONFLICT DO NOTHING;
