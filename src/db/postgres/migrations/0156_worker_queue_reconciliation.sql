-- Redis delivery is disposable; PostgreSQL remains the source of truth. A
-- worker that starts after a crash must re-publish jobs whose durable lease is
-- no longer owned, including Redis jobs that ended as failed meanwhile.
CREATE FUNCTION recoverable_job_envelopes_v1(p_limit integer DEFAULT 500)
RETURNS SETOF jobs
LANGUAGE sql
SECURITY DEFINER
SET search_path=public,pg_temp
AS $$
 SELECT j.* FROM jobs j
 WHERE (j.state='queued' AND j.run_after<=clock_timestamp())
    OR (j.state='running' AND (j.timeout_at IS NULL OR j.timeout_at<=clock_timestamp()))
 ORDER BY j.requested_at
 LIMIT greatest(1,least(coalesce(p_limit,500),5000))
$$;
REVOKE ALL ON FUNCTION recoverable_job_envelopes_v1(integer) FROM PUBLIC;
DO $$DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE has_function_privilege(rolname,'heartbeat_job_v1(uuid,integer,integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION recoverable_job_envelopes_v1(integer) TO %I',r.rolname);
 END LOOP;
END$$;
