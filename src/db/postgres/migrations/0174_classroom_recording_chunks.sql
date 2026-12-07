CREATE TABLE course_recording_chunks (
 workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 session_key uuid NOT NULL,sequence integer NOT NULL CHECK(sequence BETWEEN 0 AND 1500),
 mime_type text NOT NULL CHECK(mime_type IN ('audio/webm','audio/mp4')),sha256 text NOT NULL,object_key text NOT NULL,
 size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 6000000),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,learner_id,session_key,sequence)
);
ALTER TABLE course_recording_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_recording_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY course_recording_private ON course_recording_chunks FOR ALL USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
DO $$ DECLARE r record; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP EXECUTE format('GRANT SELECT,INSERT ON course_recording_chunks TO %I',r.rolname);END LOOP;END $$;
