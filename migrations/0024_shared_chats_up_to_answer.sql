ALTER TABLE "rag_shared_chats" DROP CONSTRAINT "rag_shared_chats_conversation_id_unique";--> statement-breakpoint
ALTER TABLE "rag_shared_chats" ADD COLUMN "up_to_message_id" integer;--> statement-breakpoint
ALTER TABLE "rag_shared_chats" ADD CONSTRAINT "rag_shared_chats_up_to_message_id_rag_messages_id_fk" FOREIGN KEY ("up_to_message_id") REFERENCES "public"."rag_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rag_shared_chats_whole_chat_unique" ON "rag_shared_chats" USING btree ("conversation_id") WHERE "rag_shared_chats"."up_to_message_id" is null;--> statement-breakpoint
ALTER TABLE "rag_shared_chats" ADD CONSTRAINT "rag_shared_chats_up_to_message_id_unique" UNIQUE("up_to_message_id");