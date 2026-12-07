CREATE TABLE course_reading_directories (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL REFERENCES learners(id), document_version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
 fingerprint text NOT NULL, chapters jsonb NOT NULL DEFAULT '[]', job_id uuid REFERENCES course_jobs(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(document_version_id,learner_id), CHECK(jsonb_typeof(chapters)='array')
);
CREATE INDEX reading_directory_workspace ON course_reading_directories(workspace_id,learner_id);
CREATE TABLE course_reading_alignments (
 id uuid PRIMARY KEY REFERENCES course_jobs(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, learner_id uuid NOT NULL REFERENCES learners(id),
 directory_id uuid NOT NULL REFERENCES course_reading_directories(id) ON DELETE CASCADE,
 note_id uuid NOT NULL REFERENCES course_artifacts(id) ON DELETE CASCADE,
 fingerprint text NOT NULL, base_versions jsonb NOT NULL, assignments jsonb,
 applied boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(directory_id,note_id,fingerprint)
);
CREATE INDEX reading_alignment_note ON course_reading_alignments(note_id,created_at DESC);
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['course_reading_directories','course_reading_alignments'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY reading_private ON %I FOR ALL USING(learner_id=(SELECT app_current_learner_id()) AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK(learner_id=(SELECT app_current_learner_id()) AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))',t);
  EXECUTE format('CREATE TRIGGER reading_write_fence BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write()',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_jobs','INSERT') LOOP
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO %I',t,r.rolname);
  END LOOP;
 END LOOP;
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_reading_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;courses jsonb='[]';directories jsonb;alignments jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_reading_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]') INTO directories FROM course_reading_directories d WHERE d.workspace_id=(c->>'id')::uuid AND d.learner_id=op.learner_id;
  SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') INTO alignments FROM course_reading_alignments a WHERE a.workspace_id=(c->>'id')::uuid AND a.learner_id=op.learner_id;
  courses:=courses||jsonb_build_array(c||jsonb_build_object('records',coalesce(c->'records','{}')||jsonb_build_object('course_reading_directories',directories,'course_reading_alignments',alignments)));
 END LOOP;
 RETURN result||jsonb_build_object('courses',courses);
END $$;
REVOKE ALL ON FUNCTION snapshot_learning_data_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'snapshot_learning_data_before_reading_v1(uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION snapshot_learning_data_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
