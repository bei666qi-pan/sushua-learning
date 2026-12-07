-- Preserve other learners’ in-flight work when one learner clears a shared course.
CREATE OR REPLACE FUNCTION request_learning_data_v1(p_id uuid,p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); old learning_data_operations%ROWTYPE; ids uuid[]; purges uuid[]:='{}'; w record; successor uuid; k text:=p_input->>'kind'; s text:=p_input->>'scope';
BEGIN
 IF who IS NULL OR p_id IS NULL OR k IS NULL OR k NOT IN ('notes','records','delete') OR s IS NULL OR s NOT IN ('all','selected') THEN RAISE EXCEPTION 'invalid_request'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('learning-data:'||who::text,0));
 SELECT * INTO old FROM learning_data_operations WHERE id=p_id;
 IF FOUND THEN
  IF old.learner_id<>who OR old.input<>p_input THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
  RETURN jsonb_build_object('id',old.id);
 END IF;
 IF EXISTS(SELECT 1 FROM learning_data_operations WHERE learner_id=who AND kind='delete' AND state IN ('queued','running','failed')) THEN RAISE EXCEPTION 'deletion_pending'; END IF;
 IF (SELECT count(*) FROM learning_data_operations WHERE learner_id=who AND created_at>now()-interval '1 hour')>=20 THEN RAISE EXCEPTION 'rate_limited'; END IF;
 IF s='all' THEN SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO ids FROM workspaces WHERE created_by_learner_id=who AND deleted_at IS NULL;
 ELSE
  SELECT array_agg(DISTINCT v::uuid ORDER BY v::uuid) INTO ids FROM jsonb_array_elements_text(p_input->'courseIds') v;
  IF coalesce(cardinality(ids),0)=0 OR cardinality(ids)>1000 THEN RAISE EXCEPTION 'invalid_request'; END IF;
 END IF;
 PERFORM 1 FROM workspaces WHERE id=ANY(ids) ORDER BY id FOR UPDATE;
 IF (SELECT count(*) FROM workspaces WHERE id=ANY(ids) AND created_by_learner_id=who AND deleted_at IS NULL)<>cardinality(ids) THEN RAISE EXCEPTION 'not_found'; END IF;
 IF k='delete' AND (CASE WHEN s='all' THEN p_input->>'confirmation' IS DISTINCT FROM '清空学习数据' ELSE cardinality(ids)<>1 OR p_input->>'confirmation' IS DISTINCT FROM (SELECT title FROM workspaces WHERE id=ids[1]) END) THEN RAISE EXCEPTION 'confirmation_required'; END IF;
 INSERT INTO learning_data_operations(id,learner_id,kind,scope,input,course_ids) VALUES(p_id,who,k,s,p_input,ids);
 IF k='delete' THEN
  -- Stop queue publication before making the workspace inaccessible.
  UPDATE course_jobs SET state='cancelled',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE (workspace_id=ANY(ids) AND NOT EXISTS(SELECT 1 FROM workspace_members m WHERE m.workspace_id=course_jobs.workspace_id AND m.learner_id<>who) OR learner_id=who AND (s='all' OR workspace_id=ANY(ids))) AND state IN ('queued','running');
  UPDATE jobs SET state='cancelled',cancel_reason='user_data_delete',finished_at=now(),updated_at=now() WHERE (workspace_id=ANY(ids) AND NOT EXISTS(SELECT 1 FROM workspace_members m WHERE m.workspace_id=jobs.workspace_id AND m.learner_id<>who) OR learner_id=who AND (s='all' OR workspace_id=ANY(ids))) AND state IN ('queued','running','cancel_requested');
  FOR w IN SELECT * FROM workspaces WHERE id=ANY(ids) ORDER BY id LOOP
   SELECT learner_id INTO successor FROM workspace_members WHERE workspace_id=w.id AND learner_id<>who ORDER BY (role='owner') DESC,learner_id LIMIT 1;
   IF successor IS NULL THEN
    purges:=array_append(purges,w.id);
    UPDATE workspaces SET deleted_at=now(),updated_at=now() WHERE id=w.id;
   ELSE
    -- Shared content remains usable by remaining members; the deleting learner loses access.
    UPDATE workspace_members SET role='viewer' WHERE workspace_id=w.id AND learner_id=who;
    UPDATE workspace_members SET role='owner' WHERE workspace_id=w.id AND learner_id=successor;
    UPDATE workspaces SET created_by_learner_id=successor,updated_at=now() WHERE id=w.id;
   END IF;
   INSERT INTO learning_data_erased_courses(learner_id,workspace_id,operation_id) VALUES(who,w.id,p_id) ON CONFLICT DO NOTHING;
  END LOOP;
  IF s='all' THEN
   INSERT INTO learning_data_erased_courses(learner_id,workspace_id,operation_id) SELECT who,workspace_id,p_id FROM workspace_members WHERE learner_id=who ON CONFLICT DO NOTHING;
  END IF;
  UPDATE learning_data_operations SET cleanup_prefixes=ARRAY(
   SELECT DISTINCT prefix FROM (
    SELECT 'course-recordings/'||workspace_id::text||'/'||who::text||'/' AS prefix FROM course_recording_chunks WHERE learner_id=who AND (s='all' OR workspace_id=ANY(ids)) AND NOT(workspace_id=ANY(purges))
    UNION SELECT 'course-media/'||workspace_id::text||'/'||id::text||'/' FROM course_artifacts WHERE learner_id=who AND (s='all' OR workspace_id=ANY(ids)) AND NOT(workspace_id=ANY(purges))
    UNION SELECT 'course-media/'||workspace_id::text||'/'||id::text||'/' FROM course_jobs WHERE learner_id=who AND (s='all' OR workspace_id=ANY(ids)) AND NOT(workspace_id=ANY(purges))
   ) prefixes) WHERE id=p_id;
  UPDATE learning_data_operations SET purge_ids=purges,storage_settle_at=CASE WHEN EXISTS(SELECT 1 FROM source_assets WHERE workspace_id=ANY(purges)) THEN now()+interval '6 minutes' END WHERE id=p_id;
  -- Invalidate earlier downloadable copies immediately.
  UPDATE learning_data_operations SET expires_at=now() WHERE learner_id=who AND kind<>'delete' AND (s='all' OR course_ids&&ids);
 END IF;
 RETURN jsonb_build_object('id',p_id);
END $$;

