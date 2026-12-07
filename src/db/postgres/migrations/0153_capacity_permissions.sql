-- Preserve the existing split between learner, worker and administrator roles.
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND rolcanlogin LOOP
  IF has_function_privilege(r.rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION console_queue_v1(text,text) TO %I',r.rolname); END IF;
  IF has_function_privilege(r.rolname,'heartbeat_job_v1(uuid,integer,integer)','EXECUTE') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION sample_capacity_v1(),console_queue_v1(text,text) TO %I',r.rolname); END IF;
 END LOOP;
END $$;
