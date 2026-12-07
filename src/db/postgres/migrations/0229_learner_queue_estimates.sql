-- This endpoint reveals anonymous counts only after checking the caller's job access.
CREATE INDEX capacity_attempts_finished_estimate_idx ON capacity_attempts(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX jobs_running_queue_snapshot_idx ON jobs(timeout_at) WHERE state IN('running','cancel_requested');
CREATE FUNCTION learner_queue_snapshot_v1(p_job uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE own_job jobs%ROWTYPE; result jsonb;
BEGIN
 SELECT j.* INTO own_job FROM jobs j WHERE j.id=p_job AND EXISTS(
  SELECT 1 FROM workspace_members m WHERE m.workspace_id=j.workspace_id AND m.learner_id=app_current_learner_id());
 IF NOT FOUND THEN RAISE EXCEPTION 'queue_job_not_found'; END IF;
 -- A provider wait inside a running call has no FIFO position. Do not invent one.
 IF own_job.state<>'queued' OR own_job.run_after>now() THEN RETURN NULL; END IF;
 WITH ahead AS (
  SELECT j.learner_id FROM jobs j WHERE j.state='queued' AND j.run_after<=now() AND
   (j.priority>own_job.priority OR (j.priority=own_job.priority AND (j.requested_at,j.id)<(own_job.requested_at,own_job.id)))
 ), samples AS (
  SELECT extract(epoch FROM a.finished_at-a.started_at) AS seconds,a.finished_at FROM capacity_attempts a
  WHERE a.finished_at>=now()-interval '15 minutes' AND a.finished_at>a.started_at AND a.outcome IN('succeeded','partially_succeeded')
 ) SELECT jsonb_build_object(
  'aheadTasks',(SELECT count(*) FROM ahead),
  'aheadPeople',(SELECT CASE WHEN count(*) FILTER(WHERE learner_id IS NULL)>0 THEN NULL ELSE count(DISTINCT learner_id) FILTER(WHERE learner_id IS DISTINCT FROM own_job.learner_id) END FROM ahead),
  'runningTasks',(SELECT count(*) FROM jobs WHERE state IN('running','cancel_requested') AND timeout_at>now()),
  'samples',(SELECT count(*) FROM samples),
  'p50Seconds',(SELECT percentile_cont(.5) WITHIN GROUP(ORDER BY seconds) FROM samples),
  'p90Seconds',(SELECT percentile_cont(.9) WITHIN GROUP(ORDER BY seconds) FROM samples),
  'lastFinishedAt',(SELECT max(finished_at) FROM samples),'asOf',now()
 ) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION learner_queue_snapshot_v1(uuid) FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['sushua_app','sushua_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION learner_queue_snapshot_v1(uuid) TO %I',role_name); END IF;
 END LOOP;
END $$;
