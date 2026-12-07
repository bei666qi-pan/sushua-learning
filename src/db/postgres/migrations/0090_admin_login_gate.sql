CREATE TABLE admin_login_gate (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  window_started_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK(attempts BETWEEN 0 AND 5),
  lease_id uuid,
  lease_until timestamptz
);
INSERT INTO admin_login_gate(singleton,window_started_at,attempts) VALUES(true,clock_timestamp(),0);
REVOKE ALL ON admin_login_gate FROM PUBLIC;

CREATE FUNCTION acquire_admin_login_gate_v1(p_lease uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE gate admin_login_gate%ROWTYPE; at timestamptz;
BEGIN
  IF p_lease IS NULL OR substring(p_lease::text FROM 15 FOR 1)<>'7' THEN RAISE EXCEPTION 'invalid_admin_login_lease'; END IF;
  SELECT * INTO gate FROM admin_login_gate WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'admin_login_gate_unavailable'; END IF;
  at:=clock_timestamp();
  IF gate.lease_until>at THEN RETURN false; END IF;
  IF gate.window_started_at+interval '15 minutes'<=at THEN
    gate.window_started_at:=at;gate.attempts:=0;
  END IF;
  IF gate.attempts>=5 THEN RETURN false; END IF;
  UPDATE admin_login_gate SET window_started_at=gate.window_started_at,
    attempts=gate.attempts+1,lease_id=p_lease,lease_until=at+interval '30 seconds' WHERE singleton;
  RETURN true;
END;
$$;
CREATE FUNCTION release_admin_login_gate_v1(p_lease uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
  UPDATE admin_login_gate SET lease_id=NULL,lease_until=NULL WHERE singleton AND lease_id=p_lease;
$$;
REVOKE ALL ON FUNCTION acquire_admin_login_gate_v1(uuid),release_admin_login_gate_v1(uuid) FROM PUBLIC;
