ALTER TABLE workspaces ADD COLUMN classroom_storage boolean NOT NULL DEFAULT false;
CREATE TABLE classroom_records(
 id uuid PRIMARY KEY,workspace_id uuid UNIQUE NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 course_id uuid REFERENCES workspaces(id),creation_hash text NOT NULL,materials jsonb NOT NULL DEFAULT '[]',
 final_manifest jsonb,summary jsonb NOT NULL DEFAULT '[]',created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(id,workspace_id,learner_id) REFERENCES course_sessions(id,workspace_id,learner_id) ON DELETE CASCADE
);
CREATE INDEX classroom_records_course ON classroom_records(learner_id,course_id,created_at DESC,id DESC);
ALTER TABLE classroom_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE classroom_records FORCE ROW LEVEL SECURITY;
CREATE POLICY classroom_records_private ON classroom_records USING(
 learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)
) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
CREATE TRIGGER classroom_records_fence BEFORE INSERT OR UPDATE ON classroom_records FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_sessions','INSERT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON classroom_records TO %I',r.rolname);
 END LOOP;
END $$;

-- Expand the operation at creation time so queue fencing, media cleanup and export
-- use the same immutable scope, including each classroom's private storage.
ALTER FUNCTION request_learning_data_v1(uuid,jsonb) RENAME TO request_learning_data_before_classrooms_v1;
CREATE FUNCTION request_learning_data_v1(p_id uuid,p_input jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;op learning_data_operations%ROWTYPE;extra uuid[]; BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('learning-data:'||app_current_learner_id()::text,0));
 SELECT * INTO op FROM learning_data_operations WHERE id=p_id;
 IF FOUND THEN RETURN request_learning_data_before_classrooms_v1(p_id,p_input);END IF;
 -- The original function validates the requested courses and confirmation first.
 result:=request_learning_data_before_classrooms_v1(p_id,p_input);
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 SELECT coalesce(array_agg(r.workspace_id),'{}') INTO extra FROM classroom_records r
 WHERE r.learner_id=op.learner_id AND r.course_id=ANY(op.course_ids) AND NOT(r.workspace_id=ANY(op.course_ids));
 IF cardinality(extra)>0 THEN
  UPDATE learning_data_operations SET course_ids=ARRAY(SELECT DISTINCT x FROM unnest(course_ids||extra) x ORDER BY x),
   purge_ids=CASE WHEN op.kind='delete' THEN ARRAY(SELECT DISTINCT x FROM unnest(purge_ids||extra) x ORDER BY x) ELSE purge_ids END WHERE id=p_id;
  IF op.kind='delete' THEN
   UPDATE course_work_items SET state='cancelled',lease_token=NULL WHERE workspace_id=ANY(extra) AND state IN ('queued','running');
   UPDATE course_jobs SET state='cancelled',lease_token=NULL WHERE workspace_id=ANY(extra) AND state IN ('queued','running');
   UPDATE jobs SET state='cancelled',cancel_reason='user_data_delete',finished_at=now(),updated_at=now() WHERE workspace_id=ANY(extra) AND state IN ('queued','running','cancel_requested');
   UPDATE workspaces SET deleted_at=now(),updated_at=now() WHERE id=ANY(extra) AND created_by_learner_id=op.learner_id;
   INSERT INTO learning_data_erased_courses(learner_id,workspace_id,operation_id) SELECT op.learner_id,x,p_id FROM unnest(extra) x ON CONFLICT DO NOTHING;
   UPDATE learning_data_operations SET expires_at=now() WHERE learner_id=op.learner_id AND kind<>'delete' AND course_ids&&extra;
  END IF;
 END IF;
 RETURN result;
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_classrooms_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;cs jsonb='[]';rows jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_classrooms_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') INTO rows FROM classroom_records r WHERE r.workspace_id=(c->>'id')::uuid AND r.learner_id=op.learner_id;
  cs:=cs||jsonb_build_array(c||jsonb_build_object('records',coalesce(c->'records','{}')||jsonb_build_object('classroom_records',rows)));
 END LOOP;RETURN result||jsonb_build_object('courses',cs);
END $$;
DO $$ DECLARE name text;r record;BEGIN
 FOREACH name IN ARRAY ARRAY['request_learning_data_v1','snapshot_learning_data_v1'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I(%s) FROM PUBLIC',name,CASE WHEN name='request_learning_data_v1' THEN 'uuid,jsonb' ELSE 'uuid' END);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,CASE WHEN name='request_learning_data_v1' THEN 'request_learning_data_before_classrooms_v1(uuid,jsonb)' ELSE 'snapshot_learning_data_before_classrooms_v1(uuid)' END,'EXECUTE') LOOP
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I(%s) TO %I',name,CASE WHEN name='request_learning_data_v1' THEN 'uuid,jsonb' ELSE 'uuid' END,r.rolname);
  END LOOP;
 END LOOP;
END $$;
