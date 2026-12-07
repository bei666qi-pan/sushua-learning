CREATE TABLE course_live_slices (
 workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 session_key uuid NOT NULL,sequence integer NOT NULL CHECK(sequence BETWEEN 0 AND 7200),
 sha256 text NOT NULL,text_content text NOT NULL CHECK(char_length(text_content)<=2000),
 duration_ms integer NOT NULL CHECK(duration_ms BETWEEN 1 AND 20000),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,learner_id,session_key,sequence)
);
CREATE INDEX course_live_slices_learner_day ON course_live_slices(learner_id,created_at);
ALTER TABLE course_live_slices ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_live_slices FORCE ROW LEVEL SECURITY;
CREATE POLICY course_live_slices_private ON course_live_slices FOR ALL USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
DO $$ DECLARE r record; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP EXECUTE format('GRANT SELECT,INSERT ON course_live_slices TO %I',r.rolname);END LOOP;END $$;
CREATE OR REPLACE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;t text;pending text[];remaining text[];progress boolean; ids uuid[];
BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 ids:=op.purge_ids;
 SELECT string_agg(format('d_%s AS (DELETE FROM %I WHERE workspace_id=ANY($1))',row_number,table_name),',') INTO t
 FROM (SELECT c.table_name,row_number() OVER(ORDER BY c.table_name) FROM information_schema.columns c
 JOIN information_schema.tables it ON it.table_schema=c.table_schema AND it.table_name=c.table_name
 WHERE c.table_schema='public' AND c.column_name='workspace_id' AND it.table_type='BASE TABLE'
 AND c.table_name NOT IN ('learning_data_erased_courses')) q;
 EXECUTE 'WITH '||t||', console_cleanup AS (DELETE FROM console_retries WHERE original_job_id IN (SELECT id FROM jobs WHERE workspace_id=ANY($1))) DELETE FROM workspaces WHERE id=ANY($1) AND deleted_at IS NOT NULL' USING ids;
 DELETE FROM course_jobs WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_artifact_versions WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_artifacts WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_recording_chunks WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_live_slices WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM response_assessments WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM learning_assists WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM attempts WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 FOREACH t IN ARRAY ARRAY['review_logs','review_states','mastery_events','mastery_states','annotation_documents'] LOOP
  EXECUTE format('DELETE FROM %I WHERE learner_id=$1 AND ($2=''all'' OR workspace_id=ANY($3))',t) USING op.learner_id,op.scope,op.course_ids;
 END LOOP;
 IF op.scope='all' THEN DELETE FROM annotation_bank_access WHERE learner_id=op.learner_id; END IF;
END $$;
