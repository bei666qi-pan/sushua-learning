-- Report the same learner-wide daily admission condition used by the link
-- dispatcher. Workspace RLS otherwise hides jobs in the learner's other courses.
CREATE FUNCTION course_link_daily_limit_v1() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=app_current_learner_id();
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'not_found';END IF;
 RETURN NOT energy_unlimited_v1() AND (SELECT count(*) FROM course_jobs WHERE learner_id=actor AND created_at>=date_trunc('day',now()))>=30;
END $$;
REVOKE ALL ON FUNCTION course_link_daily_limit_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_jobs','SELECT') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION course_link_daily_limit_v1() TO %I',r.rolname);
 END LOOP;
END $$;
