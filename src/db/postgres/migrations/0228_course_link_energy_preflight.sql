-- Reuse reservation rules in a rolled-back subtransaction. No second price calculator or holds.
CREATE FUNCTION check_course_link_energy_v1(p_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE episode record;BEGIN
 IF app_current_learner_id() IS NULL OR cardinality(p_ids)>10000 THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 PERFORM assert_learner_access_v1(app_current_learner_id());
 IF EXISTS(SELECT 1 FROM unnest(p_ids) AS requested(id) WHERE NOT EXISTS(
  SELECT 1 FROM course_link_episodes e JOIN workspaces w ON w.id=e.workspace_id
  WHERE e.id=requested.id AND e.learner_id=app_current_learner_id() AND e.workspace_id=app_current_workspace_id()
  AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL
  AND learning_data_workspace_available(e.workspace_id,e.learner_id)
 )) THEN RAISE EXCEPTION 'not_found';END IF;
 BEGIN
  FOR episode IN
   SELECT e.id,e.duration,e.job_id,s.policy FROM course_link_episodes e
   LEFT JOIN energy_policy_snapshots s ON s.source='course_jobs' AND s.resource_id=e.job_id
   WHERE e.id=ANY(p_ids) ORDER BY e.id
  LOOP
   -- Legacy jobs without snapshots remain exempt, matching energy_work_begin_v1.
   IF episode.job_id IS NOT NULL AND episode.policy IS NULL THEN CONTINUE;END IF;
   PERFORM set_config('app.energy_policy',coalesce(episode.policy::text,''),true);
   PERFORM energy_reserve_v1('course:'||coalesce(episode.job_id,episode.id)::text,'audio',greatest(300000,ceil(episode.duration*1000)::bigint));
  END LOOP;
  -- Roll back account recovery, policy settings, reservations and ledger writes on success too.
  RAISE EXCEPTION USING ERRCODE='PZ001',MESSAGE='energy_probe_complete';
 EXCEPTION WHEN SQLSTATE 'PZ001' THEN NULL;
 END;
END $$;
REVOKE ALL ON FUNCTION check_course_link_energy_v1(uuid[]) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION check_course_link_energy_v1(uuid[]) TO %I',r.rolname);
 END LOOP;
END $$;
