ALTER TABLE "rag_user_settings" ADD COLUMN "sensitive_data_consent_at" timestamp;--> statement-breakpoint
ALTER TABLE "rag_user_settings" ADD COLUMN "sensitive_data_consent_version" text;