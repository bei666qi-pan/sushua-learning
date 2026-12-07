-- Enrollment is frozen on new classroom creation; enabling the flag never charges old sessions.
ALTER TABLE course_sessions ADD COLUMN learning_checks_requested boolean NOT NULL DEFAULT false;
CREATE TABLE course_learning_checks (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),session_id uuid NOT NULL,
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 200),automatic boolean NOT NULL DEFAULT false,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','complete','partial','cancelled')),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,workspace_id,learner_id),UNIQUE(session_id,learner_id,request_key),
 FOREIGN KEY(session_id,workspace_id,learner_id) REFERENCES course_sessions(id,workspace_id,learner_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX course_learning_checks_automatic ON course_learning_checks(session_id,learner_id) WHERE automatic;
CREATE INDEX course_learning_checks_recent ON course_learning_checks(workspace_id,learner_id,created_at DESC,id);
CREATE TABLE course_learning_check_items (
 round_id uuid NOT NULL,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),section_id uuid NOT NULL REFERENCES course_note_sections(id) ON DELETE CASCADE,
 ordinal integer NOT NULL CHECK(ordinal BETWEEN 0 AND 2),title text NOT NULL,start_ms integer NOT NULL,end_ms integer NOT NULL,
 document_version_id uuid REFERENCES document_versions(id),preparation_id uuid REFERENCES learning_preparations(id),question_version_id uuid REFERENCES question_versions(id),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','preparing','ready','partial','unavailable','cancelled')),error_code text,owns_preparation boolean NOT NULL DEFAULT false,
 PRIMARY KEY(round_id,section_id),UNIQUE(round_id,ordinal),
 FOREIGN KEY(round_id,workspace_id,learner_id) REFERENCES course_learning_checks(id,workspace_id,learner_id) ON DELETE CASCADE
);
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['course_learning_checks','course_learning_check_items'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY private_class_check ON %I FOR ALL USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))',t);
  EXECUTE format('CREATE TRIGGER class_check_data_fence BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write()',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO %I',t,r.rolname);END LOOP;
 END LOOP;
END $$;
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_class_checks_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 DELETE FROM course_learning_check_items WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_learning_checks WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 PERFORM finish_learning_delete_before_class_checks_v1(p_id);END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_class_checks_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE result jsonb;c jsonb;cs jsonb='[]';records jsonb;t text;rows jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;result:=snapshot_learning_data_before_class_checks_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP records:=coalesce(c->'records','{}');
 FOREACH t IN ARRAY ARRAY['course_learning_checks','course_learning_check_items'] LOOP
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)),''[]''::jsonb) FROM %I r WHERE workspace_id=$1 AND learner_id=$2',t) INTO rows USING (c->>'id')::uuid,op.learner_id;
  records:=records||jsonb_build_object(t,rows);END LOOP;
 cs:=cs||jsonb_build_array(c||jsonb_build_object('records',records));END LOOP;RETURN result||jsonb_build_object('courses',cs);END $$;
CREATE FUNCTION pending_course_learning_checks_v1() RETURNS TABLE(workspace_id uuid,learner_id uuid,session_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT s.workspace_id,s.learner_id,s.id FROM course_sessions s JOIN workspaces w ON w.id=s.workspace_id
 WHERE w.deleted_at IS NULL AND s.kind='classroom' AND s.state IN ('complete','partial')
 AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=s.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 AND ((s.learning_checks_requested AND NOT EXISTS(SELECT 1 FROM course_learning_checks r WHERE r.session_id=s.id AND r.automatic)) OR EXISTS(SELECT 1 FROM course_learning_checks r WHERE r.session_id=s.id AND r.state IN ('queued','running')))
 ORDER BY s.updated_at,s.id LIMIT 4
$$;
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['finish_learning_delete_v1','snapshot_learning_data_v1'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I(uuid) FROM PUBLIC',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,replace(t,'_v1','_before_class_checks_v1')||'(uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %I(uuid) TO %I',t,r.rolname);END LOOP;
 END LOOP;
 REVOKE ALL ON FUNCTION pending_course_learning_checks_v1() FROM PUBLIC;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v1(text)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION pending_course_learning_checks_v1() TO %I',r.rolname);END LOOP;
END $$;
