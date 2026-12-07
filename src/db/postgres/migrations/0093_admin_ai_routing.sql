-- Public routing only. Credentials belong in the separate secret mechanism.
CREATE TABLE admin_ai_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  version integer NOT NULL CHECK(version>0),
  routing jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON admin_ai_settings FROM PUBLIC;

CREATE FUNCTION save_admin_ai_routing_v1(p_base_version integer,p_routing jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target jsonb; name text; next_version integer;
BEGIN
  IF p_base_version IS NULL OR p_base_version<0 OR p_base_version>=2147483647
    OR jsonb_typeof(p_routing) IS DISTINCT FROM 'object'
    OR NOT (p_routing ?& ARRAY['primary','fallback'])
    OR (p_routing - ARRAY['primary','fallback']) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_admin_ai_routing';
  END IF;
  FOREACH name IN ARRAY ARRAY['primary','fallback'] LOOP
    target:=p_routing->name;
    IF jsonb_typeof(target) IS DISTINCT FROM 'object'
      OR NOT (target ?& ARRAY['provider','baseUrl','model'])
      OR (target - ARRAY['provider','baseUrl','model']) <> '{}'::jsonb
      OR jsonb_typeof(target->'model') IS DISTINCT FROM 'string'
      OR (target->>'model') !~ '^[A-Za-z0-9][A-Za-z0-9_./:-]{0,159}$'
      OR jsonb_typeof(target->'baseUrl') IS DISTINCT FROM 'string'
      OR jsonb_typeof(target->'provider') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_admin_ai_routing';
    END IF;
    IF (name='primary' AND ((target->>'provider')<>'minimax' OR (target->>'baseUrl') NOT IN ('https://api.minimaxi.com/v1','https://api.minimax.io/v1')))
      OR (name='fallback' AND ((target->>'provider')<>'volcano' OR (target->>'baseUrl')<>'https://ark.cn-beijing.volces.com/api/v3')) THEN
      RAISE EXCEPTION 'invalid_admin_ai_routing';
    END IF;
  END LOOP;
  IF p_base_version=0 THEN
    INSERT INTO admin_ai_settings(singleton,version,routing) VALUES(true,1,p_routing)
      ON CONFLICT(singleton) DO NOTHING RETURNING version INTO next_version;
  ELSE
    UPDATE admin_ai_settings SET version=version+1,routing=p_routing,updated_at=clock_timestamp()
      WHERE singleton AND version=p_base_version RETURNING version INTO next_version;
  END IF;
  IF next_version IS NULL THEN RAISE EXCEPTION 'admin_ai_version_conflict'; END IF;
  RETURN next_version;
END;
$$;
REVOKE ALL ON FUNCTION save_admin_ai_routing_v1(integer,jsonb) FROM PUBLIC;
