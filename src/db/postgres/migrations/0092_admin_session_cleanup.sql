-- Bounded maintenance operation. Expiry checks during authentication remain
-- authoritative even when physical cleanup has not run yet.
CREATE FUNCTION purge_expired_admin_sessions_v1() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE removed integer;
BEGIN
  WITH expired AS (
    SELECT token_hash FROM admin_sessions WHERE expires_at<=statement_timestamp()
    ORDER BY expires_at,token_hash LIMIT 1000 FOR UPDATE SKIP LOCKED
  )
  DELETE FROM admin_sessions s USING expired e WHERE s.token_hash=e.token_hash;
  GET DIAGNOSTICS removed=ROW_COUNT;
  RETURN removed;
END;
$$;
REVOKE ALL ON FUNCTION purge_expired_admin_sessions_v1() FROM PUBLIC;
