-- Called only by trusted admin-auth code after successful password verification.
-- Database admission alone does not constitute password authentication.
CREATE FUNCTION issue_admin_session_v1(p_lease uuid,p_hash text,p_version text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE gate admin_login_gate%ROWTYPE; expiry timestamptz;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_version IS NULL
    OR p_version !~ '^[a-zA-Z0-9._-]{1,128}$' THEN RAISE EXCEPTION 'invalid_admin_session'; END IF;
  SELECT * INTO gate FROM admin_login_gate WHERE singleton FOR UPDATE;
  IF NOT FOUND OR p_lease IS NULL OR gate.lease_id IS DISTINCT FROM p_lease
    OR gate.lease_until IS NULL OR gate.lease_until<=clock_timestamp() THEN
    RAISE EXCEPTION 'admin_login_lease_unavailable';
  END IF;
  expiry:=clock_timestamp()+interval '8 hours';
  INSERT INTO admin_sessions(token_hash,credential_version,expires_at) VALUES(p_hash,p_version,expiry);
  UPDATE admin_login_gate SET lease_id=NULL,lease_until=NULL WHERE singleton;
  RETURN expiry;
END;
$$;
REVOKE ALL ON FUNCTION issue_admin_session_v1(uuid,text,text) FROM PUBLIC;
