-- The read-only Postgres role of the admin app (chatlds-admin): counts, lists and the sign-in
-- log. Run it by hand, once per database, in Neon's SQL editor as the owner, after migration
-- 0017. First replace CHANGE_ME with a long random password (openssl rand -hex 32).
-- The role can't read password hashes, session tokens, TOTP secrets, emailed codes, purchase
-- tokens, or anything people wrote: titles, questions, answers, comments, memory.
-- Grants are by column, so a new column is invisible until it is added here: run the file
-- again from the first GRANT on.

CREATE ROLE admin_reader LOGIN PASSWORD 'CHANGE_ME' CONNECTION LIMIT 20;
ALTER ROLE admin_reader SET default_transaction_read_only = on;
ALTER ROLE admin_reader SET statement_timeout = '10s';

GRANT USAGE ON SCHEMA public TO admin_reader;
GRANT SELECT ON auth_users, auth_events, security_events, rag_stripe_subscriptions TO admin_reader;
GRANT SELECT (id, user_id, expires_at, ip_address, user_agent, impersonated_by, two_factor_at, created_at, updated_at)
  ON auth_sessions TO admin_reader;
GRANT SELECT (id, user_id, provider_id, created_at, updated_at) ON auth_accounts TO admin_reader;
GRANT SELECT (clerk_user_id, product_id, base_plan_id, state, expires_at, entitled_until, auto_renewing, updated_at)
  ON rag_play_subscriptions TO admin_reader;
GRANT SELECT (id, clerk_user_id, language, response_style, generation_status, created_at, updated_at)
  ON rag_conversations TO admin_reader;
GRANT SELECT (id, conversation_id, clerk_user_id, feedback, created_at) ON rag_message_feedback TO admin_reader;
GRANT SELECT (clerk_user_id, last_profiled_at, created_at, updated_at) ON rag_user_memory_profiles TO admin_reader;

-- rag_messages without the texts. A view, because the numbers sit in details_json next to the
-- suggested questions.
CREATE OR REPLACE VIEW admin_message_stats AS
SELECT
  id,
  conversation_id,
  role,
  created_at,
  details_json ->> 'model' AS model,
  (details_json ->> 'inputTokens')::bigint AS input_tokens,
  (details_json ->> 'cachedInputTokens')::bigint AS cached_input_tokens,
  (details_json ->> 'outputTokens')::bigint AS output_tokens,
  (details_json ->> 'costUsd')::numeric AS cost_usd,
  (details_json ->> 'latencyMs')::numeric AS latency_ms
FROM rag_messages;
GRANT SELECT ON admin_message_stats TO admin_reader;
