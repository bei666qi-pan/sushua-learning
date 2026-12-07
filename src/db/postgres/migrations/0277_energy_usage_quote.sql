CREATE OR REPLACE FUNCTION energy_usage_quote_policy_v2() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p energy_policy%ROWTYPE;BEGIN
 PERFORM assert_learner_access_v1(app_current_learner_id());
 IF app_current_learner_id() IS NULL THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 SELECT * INTO STRICT p FROM energy_policy WHERE id FOR SHARE;
 RETURN jsonb_build_object('version',p.version,'enabled',p.usage_enabled,'unlimited',p.unlimited,'config',p.usage_config,'legacy',p.config->'prices'->'document');
END $$;
REVOKE ALL ON FUNCTION energy_usage_quote_policy_v2() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_v1(integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_usage_quote_policy_v2() TO %I',r.rolname);
 END LOOP;
END $$;
