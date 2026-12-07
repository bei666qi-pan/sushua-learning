CREATE TABLE course_retests (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 question_version_id uuid NOT NULL REFERENCES question_versions(id) ON DELETE CASCADE,
 attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
 origin_response_id uuid NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
 original_response jsonb NOT NULL CHECK(jsonb_typeof(original_response)='object'),
 original_stem text NOT NULL,context_hash text,
 due_at timestamptz NOT NULL,state text NOT NULL DEFAULT 'scheduled' CHECK(state IN ('scheduled','preparing','ready','complete','paused','failed')),
 explain_job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,check_job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
 started_at timestamptz,completed_at timestamptz,selected_answer text,correct boolean,result jsonb,error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(learner_id,question_version_id),UNIQUE(origin_response_id),
 CHECK((selected_answer IS NULL AND correct IS NULL) OR (selected_answer IS NOT NULL AND correct IS NOT NULL))
);
CREATE INDEX course_retests_due ON course_retests(learner_id,due_at,id) WHERE state='scheduled';
CREATE INDEX course_retests_scope ON course_retests(workspace_id,learner_id,created_at DESC);
CREATE INDEX course_retests_started ON course_retests(learner_id,started_at) WHERE started_at IS NOT NULL;
ALTER TABLE course_retests ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_retests FORCE ROW LEVEL SECURITY;
CREATE POLICY course_retests_private ON course_retests FOR ALL USING(
 learner_id=app_current_learner_id() AND learning_data_workspace_available(workspace_id,learner_id)
 AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=learner_id AND w.deleted_at IS NULL)
) WITH CHECK(
 learner_id=app_current_learner_id() AND learning_data_workspace_available(workspace_id,learner_id)
 AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=learner_id AND w.deleted_at IS NULL)
);
CREATE TRIGGER course_retests_data_fence BEFORE INSERT OR UPDATE ON course_retests FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();
CREATE FUNCTION freeze_course_retest_origin_v1() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF ROW(NEW.workspace_id,NEW.learner_id,NEW.question_version_id,NEW.attempt_id,NEW.origin_response_id,NEW.original_response,NEW.original_stem,NEW.context_hash,NEW.due_at)
  IS DISTINCT FROM ROW(OLD.workspace_id,OLD.learner_id,OLD.question_version_id,OLD.attempt_id,OLD.origin_response_id,OLD.original_response,OLD.original_stem,OLD.context_hash,OLD.due_at)
 THEN RAISE EXCEPTION 'course_retest_origin_immutable';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER course_retests_origin_fence BEFORE UPDATE ON course_retests FOR EACH ROW EXECUTE FUNCTION freeze_course_retest_origin_v1();
REVOKE ALL ON FUNCTION freeze_course_retest_origin_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON course_retests TO %I',r.rolname);
 END LOOP;
END $$;

-- Erase retests before their original responses/jobs, preserving all previous erasure fences.
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_retests_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 DELETE FROM course_retests WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 PERFORM finish_learning_delete_before_retests_v1(p_id);
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_retests_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;courses jsonb='[]';records jsonb;rows jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;result:=snapshot_learning_data_before_retests_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at,r.id),'[]') INTO rows FROM course_retests r WHERE r.workspace_id=(c->>'id')::uuid AND r.learner_id=op.learner_id;
  records:=coalesce(c->'records','{}')||jsonb_build_object('course_retests',rows);
  courses:=courses||jsonb_build_array(c||jsonb_build_object('records',records));
 END LOOP;
 RETURN result||jsonb_build_object('courses',courses);
END $$;
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['finish_learning_delete_v1','snapshot_learning_data_v1'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I(uuid) FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,replace(t,'_v1','_before_retests_v1')||'(uuid)','EXECUTE') LOOP
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I(uuid) TO %I',t,r.rolname);
  END LOOP;
 END LOOP;
END $$;
