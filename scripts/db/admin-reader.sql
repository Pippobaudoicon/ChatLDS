-- The read-only Postgres role of the admin app (chatlds-admin): counts, lists and the sign-in
-- log. Run the whole file by hand in Neon's SQL editor, as the owner, after migration 0017.
-- First time on a database: replace CHANGE_ME with a long random password (openssl rand -hex 32).
-- Again, after changing it or to repair the role: as it is, the password stays.
-- It is one block: it all happens or nothing does. It takes away whatever the role had, gives
-- only what is listed here, and fails if it could still write.
-- The role can't read password hashes, session tokens, TOTP secrets, emailed codes, purchase
-- tokens, or anything people wrote: titles, questions, answers, comments, memory.
-- Grants are by column, so a new column is invisible until it is added here.

DO $$
DECLARE
  new_password text := 'CHANGE_ME';
  item record;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'admin_reader') THEN
    IF new_password = 'CHANGE' || '_ME' THEN
      RAISE EXCEPTION 'Replace the password first';
    END IF;
    EXECUTE format('CREATE ROLE admin_reader PASSWORD %L', new_password);
  END IF;

  ALTER ROLE admin_reader LOGIN NOINHERIT NOCREATEDB NOCREATEROLE CONNECTION LIMIT 20;
  EXECUTE format('ALTER ROLE admin_reader IN DATABASE %I RESET ALL', current_database());
  ALTER ROLE admin_reader RESET ALL;
  -- A second lock only: a session can turn it off. What stops writes is having no grant for them.
  ALTER ROLE admin_reader SET default_transaction_read_only = on;
  ALTER ROLE admin_reader SET statement_timeout = '10s';

  -- Take everything away, grants on single columns included.
  FOR item IN
    SELECT roleid::regrole AS role FROM pg_auth_members WHERE member = 'admin_reader'::regrole
  LOOP
    EXECUTE format('REVOKE %s FROM admin_reader', item.role);
  END LOOP;
  FOR item IN
    SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
  LOOP
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM admin_reader', item.nspname);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM admin_reader', item.nspname);
    EXECUTE format('REVOKE ALL ON ALL ROUTINES IN SCHEMA %I FROM admin_reader', item.nspname);
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM admin_reader', item.nspname);
  END LOOP;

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

  -- Whatever the role was before, or gets through PUBLIC or another role.
  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname = 'admin_reader'
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_auth_members WHERE member = 'admin_reader'::regrole
  ) OR EXISTS (
    SELECT FROM pg_class
    WHERE relkind IN ('r', 'p', 'v', 'm', 'f')
      AND relnamespace::regnamespace::text !~ '^(pg_|information_schema)'
      AND (
        has_table_privilege('admin_reader', oid, 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
        OR has_any_column_privilege('admin_reader', oid, 'INSERT, UPDATE')
      )
  ) OR EXISTS (
    SELECT FROM pg_class
    WHERE relnamespace::regnamespace::text !~ '^(pg_|information_schema)'
      -- CASE, or it may be asked about a table, which is an error.
      AND CASE WHEN relkind = 'S' THEN has_sequence_privilege('admin_reader', oid, 'USAGE, UPDATE') END
  ) OR EXISTS (
    SELECT FROM pg_namespace
    WHERE nspname !~ '^(pg_|information_schema)' AND has_schema_privilege('admin_reader', oid, 'CREATE')
  ) OR EXISTS (
    SELECT FROM pg_class WHERE relowner = 'admin_reader'::regrole
  ) THEN
    RAISE EXCEPTION 'admin_reader can do more than read: nothing was changed, look at the queries below';
  END IF;
END $$;

-- What it can do now. 1: every flag false but rolcanlogin, and the two settings.
SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolreplication,
  rolbypassrls, rolconnlimit, rolconfig
FROM pg_roles WHERE rolname = 'admin_reader';

-- 2: roles it belongs to. No rows.
SELECT roleid::regrole AS member_of FROM pg_auth_members WHERE member = 'admin_reader'::regrole;

-- 3: the tables it reaches, counting PUBLIC. Eleven rows, can_write false; reads = the columns, or all.
SELECT
  c.oid::regclass AS relation,
  CASE
    WHEN has_table_privilege('admin_reader', c.oid, 'SELECT') THEN 'all'
    ELSE (
      SELECT string_agg(attname, ', ' ORDER BY attnum) FROM pg_attribute
      WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped
        AND has_column_privilege('admin_reader', c.oid, attnum, 'SELECT')
    )
  END AS reads,
  has_table_privilege('admin_reader', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
    OR has_any_column_privilege('admin_reader', c.oid, 'INSERT, UPDATE') AS can_write
FROM pg_class c
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND c.relnamespace::regnamespace::text !~ '^(pg_|information_schema)'
  AND (
    has_any_column_privilege('admin_reader', c.oid, 'SELECT, INSERT, UPDATE')
    OR has_table_privilege('admin_reader', c.oid, 'DELETE, TRUNCATE, TRIGGER')
  )
ORDER BY 1;
