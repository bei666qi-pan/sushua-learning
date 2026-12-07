-- A retried manifest waits for quota admission; an old failed job must not overwrite it.
CREATE OR REPLACE FUNCTION dispatch_course_links_v1() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE pending record; n integer; active integer; target uuid;
BEGIN
 -- The dispatcher serializes admission, not the work. Match the existing per-learner budget lock.
 IF NOT pg_try_advisory_xact_lock(hashtext('course-link-dispatch')) THEN RETURN; END IF;
 UPDATE course_jobs j SET state='queued',lease_token=NULL,lease_until=NULL,updated_at=now()
 FROM course_link_episodes e WHERE e.job_id=j.id AND j.state='running' AND j.lease_until<now()
 AND e.stage NOT IN ('cancelled','complete','failed') AND learning_data_workspace_available(e.workspace_id,e.learner_id);
 UPDATE course_link_episodes e SET stage=j.state,error=j.error,updated_at=now() FROM course_jobs j
 WHERE e.job_id=j.id AND j.state IN ('failed','cancelled') AND e.stage NOT IN ('complete','failed','cancelled','waiting')
 AND learning_data_workspace_available(e.workspace_id,e.learner_id);
 FOR pending IN SELECT x.* FROM course_link_episodes x JOIN workspaces w ON w.id=x.workspace_id
 WHERE x.stage='waiting' AND w.deleted_at IS NULL AND learning_data_workspace_available(x.workspace_id,x.learner_id)
 AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=x.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 ORDER BY x.created_at,x.page LIMIT 1000 LOOP
  PERFORM pg_advisory_xact_lock(hashtext('course-budget:'||pending.learner_id::text));
  SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now())),count(*) FILTER(WHERE state IN ('queued','running')) INTO n,active FROM course_jobs WHERE learner_id=pending.learner_id;
  IF n>=30 OR active>=3 THEN CONTINUE; END IF;
  target:=coalesce(pending.job_id,pending.id);
  INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key)
   VALUES(target,pending.workspace_id,pending.learner_id,'link',jsonb_build_object('episodeId',pending.id),'episode:'||pending.id::text,'link-episode:'||pending.id::text)
   ON CONFLICT(id) DO UPDATE SET state='queued',error=NULL,lease_token=NULL,lease_until=NULL;
  UPDATE course_link_episodes SET job_id=target,stage='queued',error=NULL,updated_at=now() WHERE id=pending.id AND stage='waiting';
 END LOOP;
END $$;
