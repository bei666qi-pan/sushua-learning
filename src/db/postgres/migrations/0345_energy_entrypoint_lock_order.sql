-- Legacy admission/read helpers can initialize accounts before calling usage
-- helpers. Keep the same lock order for runtime and direct SQL callers.
DO $$ DECLARE f record;definition text;BEGIN
 FOR f IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
  WHERE n.nspname='public' AND p.proname LIKE 'energy_%' AND p.provolatile='v' AND p.prorettype<>'trigger'::regtype AND l.lanname='plpgsql'
 LOOP
  definition:=pg_get_functiondef(f.oid);
  IF definition !~* '\mBEGIN\M' THEN RAISE EXCEPTION 'energy_lock_boundary_missing';END IF;
  IF definition !~* '\mBEGIN\M\s+PERFORM\s+pg_advisory_xact_lock\(815101\)' THEN
   EXECUTE regexp_replace(definition,'\mBEGIN\M','BEGIN PERFORM pg_advisory_xact_lock(815101);','i');
  END IF;
 END LOOP;
END $$;
