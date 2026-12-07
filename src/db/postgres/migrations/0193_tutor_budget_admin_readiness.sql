-- Console provider edits use the same policy guard before saving file settings.
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('sushua_console_write','sushua_console_local_write') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION assert_tutor_budget_routing_v1(jsonb) TO %I',r.rolname);
  END LOOP;
END $$;
