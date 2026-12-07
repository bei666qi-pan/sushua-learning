-- A trustworthy size probe extends the existing frozen-price reservation before
-- another paid call. Only an actual balance shortage pauses processing.
CREATE OR REPLACE FUNCTION energy_work_require_v1(p_source text,p_id uuid,p_quantity bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;BEGIN
 IF p_quantity IS NULL OR p_quantity NOT BETWEEN 0 AND 86400000 THEN RAISE EXCEPTION 'invalid_energy_quantity';END IF;
 SELECT e.* INTO r FROM energy_requests e JOIN energy_work_links w ON w.request_id=e.id
 WHERE w.source=p_source AND w.resource_id=p_id AND w.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RETURN NULL;END IF;
 PERFORM assert_learner_access_v1(app_current_learner_id());
 IF p_quantity>r.authorized_quantity OR r.state<>'held' THEN
  BEGIN
   PERFORM energy_reserve_v1(r.request_key,r.kind,greatest(p_quantity,r.authorized_quantity),true);
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'energy_insufficient' THEN RAISE;END IF;
   UPDATE energy_requests SET required_quantity=greatest(coalesce(required_quantity,0),p_quantity),
    metered_quantity=greatest(coalesce(metered_quantity,0),p_quantity) WHERE id=r.id;
   RETURN jsonb_build_object('ready',false,'requestId',r.id,'requiredQuantity',p_quantity);
  END;
 END IF;
 UPDATE energy_requests SET metered_quantity=greatest(coalesce(metered_quantity,0),p_quantity),
  required_quantity=CASE WHEN required_quantity<=authorized_quantity THEN NULL ELSE required_quantity END WHERE id=r.id;
 RETURN jsonb_build_object('ready',true,'requestId',r.id);
END $$;

-- An open recording is awaiting the user's complete upload manifest. Creating
-- the session or uploading some chunks does not submit a processing request.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$CASE s.state WHEN 'active' THEN 'running' WHEN 'finishing' THEN 'running' ELSE s.state END$old$,
  $new$CASE s.state WHEN 'active' THEN 'paused' WHEN 'finishing' THEN 'running' ELSE s.state END$new$);
 definition:=replace(definition,$old$(SELECT i.error FROM course_work_items i WHERE i.session_id=s.id AND i.state='failed' ORDER BY i.created_at DESC LIMIT 1)$old$,
  $new$CASE WHEN s.state='active' THEN 'recording_incomplete' ELSE (SELECT i.error FROM course_work_items i WHERE i.session_id=s.id AND i.state='failed' ORDER BY i.created_at DESC LIMIT 1) END$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_recording_state_not_updated';END IF;
 EXECUTE definition;
 definition:=pg_get_functiondef('console_attention_v2()'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$FROM course_sessions WHERE state IN('active','finishing')$old$,$new$FROM course_sessions WHERE state='finishing'$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_recording_attention_not_updated';END IF;
 EXECUTE definition;
END $$;

-- Restoring only the child parse leaves the user request permanently failed.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('energy_resume_v1(uuid)'::regprocedure);previous:=definition;
 definition:=replace(definition,' RETURN result;', $new$
 UPDATE learning_preparations p SET state=CASE WHEN EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id) THEN 'running' ELSE 'waiting' END,
  error_code=NULL,lease_until=NULL,updated_at=now()
 WHERE p.learner_id=app_current_learner_id() AND p.state IN('failed','paused')
  AND p.error_code IN('energy_insufficient','energy_confirmation_required')
  AND EXISTS(SELECT 1 FROM energy_work_links l JOIN jobs j ON j.id=l.resource_id
   WHERE l.request_id=r.id AND l.source='job' AND j.state='queued' AND j.learner_id=p.learner_id AND j.workspace_id=p.workspace_id
   AND ((j.type='document.parse' AND j.resource_id=p.document_version_id)
    OR EXISTS(SELECT 1 FROM learning_batch_jobs b WHERE b.job_id=j.id AND b.preparation_id=p.id)));
 RETURN result;$new$);
 IF definition=previous THEN RAISE EXCEPTION 'energy_resume_parent_not_updated';END IF;
 EXECUTE definition;
END $$;
