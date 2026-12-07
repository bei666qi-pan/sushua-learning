-- Deployment creates these dedicated logins before migration. They receive only
-- console functions, never direct access to learner content or provider secrets.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sushua_console_auth') THEN
  GRANT USAGE ON SCHEMA public TO sushua_console_auth;
  GRANT SELECT ON admin_login_gate,admin_sessions TO sushua_console_auth;
  GRANT DELETE ON admin_sessions TO sushua_console_auth;
  GRANT EXECUTE ON FUNCTION acquire_admin_login_gate_v1(uuid),release_admin_login_gate_v1(uuid),issue_admin_session_v1(uuid,text,text),purge_expired_admin_sessions_v1() TO sushua_console_auth;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sushua_console_read') THEN
  GRANT USAGE ON SCHEMA public TO sushua_console_read;
  GRANT EXECUTE ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid),admin_learning_retention_v1(date,date,timestamptz) TO sushua_console_read;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sushua_console_write') THEN
  GRANT USAGE ON SCHEMA public TO sushua_console_write;
  GRANT EXECUTE ON FUNCTION console_settings_v1(integer,boolean),console_feedback_v1(uuid,integer,text,text,text),console_retry_v1(uuid,uuid,uuid),console_budget_v1(text,numeric,integer) TO sushua_console_write;
 END IF;
END $$;
