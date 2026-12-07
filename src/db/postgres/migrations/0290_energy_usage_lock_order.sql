-- Usage initialization used to acquire energy_accounts before reaching the
-- admission lock through settlement/publication. Other writers do the reverse.
-- Protect SQL callers as well as PostgresRuntime. Pure calculations/history
-- and AFTER INSERT capture triggers do not acquire this lock.
DO $$ DECLARE f record;definition text;BEGIN
 FOR f IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
  WHERE n.nspname='public' AND p.proname LIKE 'energy_usage_%' AND p.provolatile='v' AND p.prorettype<>'trigger'::regtype AND l.lanname='plpgsql'
 LOOP
  definition:=pg_get_functiondef(f.oid);
  IF definition !~* '\mBEGIN\M' THEN RAISE EXCEPTION 'energy_usage_lock_boundary_missing';END IF;
  EXECUTE regexp_replace(definition,'\mBEGIN\M','BEGIN PERFORM pg_advisory_xact_lock(815101);','i');
 END LOOP;
END $$;
