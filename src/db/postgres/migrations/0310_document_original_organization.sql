-- A reversible reading projection, independent of immutable blocks and learned material.
CREATE TABLE course_document_edits (
 id uuid PRIMARY KEY,job_id uuid NOT NULL UNIQUE REFERENCES course_jobs(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,learner_id uuid NOT NULL REFERENCES learners(id),
 document_version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
 directory_id uuid NOT NULL REFERENCES course_reading_directories(id) ON DELETE CASCADE,chapter_id uuid NOT NULL,
 snapshot jsonb NOT NULL,base_applied_id uuid,state text NOT NULL DEFAULT 'queued' CHECK(state IN('queued','generating','applied','superseded','failed')),
 content jsonb,error text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(octet_length(snapshot::text)<=24000000),CHECK(octet_length(content::text)<=24000000)
);
CREATE INDEX document_edits_scope ON course_document_edits(document_version_id,chapter_id,learner_id,created_at DESC,id DESC);
CREATE UNIQUE INDEX document_edits_applied ON course_document_edits(directory_id,chapter_id) WHERE state='applied';
ALTER TABLE course_document_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_document_edits FORCE ROW LEVEL SECURITY;
CREATE POLICY document_edits_private ON course_document_edits FOR ALL
 USING(learner_id=(SELECT app_current_learner_id()) AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))
 WITH CHECK(learner_id=(SELECT app_current_learner_id()) AND EXISTS(SELECT 1 FROM course_reading_directories d WHERE d.id=directory_id AND d.document_version_id=course_document_edits.document_version_id AND d.workspace_id=course_document_edits.workspace_id AND d.learner_id=app_current_learner_id()) AND EXISTS(SELECT 1 FROM course_jobs j WHERE j.id=job_id AND j.workspace_id=course_document_edits.workspace_id AND j.learner_id=app_current_learner_id()));
CREATE TRIGGER document_edits_fence BEFORE INSERT OR UPDATE ON course_document_edits FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_jobs','INSERT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON course_document_edits TO %I',r.rolname);
 END LOOP;
END $$;
DO $$ DECLARE definition text;boundary text:='IF c.kind=''audio'' AND NOT EXISTS';BEGIN
 definition:=pg_get_functiondef('energy_work_finish_v1(text,uuid,boolean)'::regprocedure);
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'document_energy_boundary_missing';END IF;
 EXECUTE replace(definition,boundary,$patch$IF c.input->>'mode'='document-organize' THEN
 SELECT CASE WHEN count(*)>0 THEN greatest(10,ceil(sum((SELECT coalesce(sum(length(part->>'text')),0) FROM jsonb_array_elements(e.snapshot->'sources') part))/1000.0)::bigint) ELSE 0 END INTO qty
 FROM course_document_edits e WHERE e.job_id=c.id AND e.state='applied';
 END IF;
 IF c.kind='audio' AND NOT EXISTS$patch$);
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_document_edits_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;courses jsonb='[]';rows jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_document_edits_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(e)),'[]'::jsonb) INTO rows FROM course_document_edits e WHERE e.workspace_id=(c->>'id')::uuid AND e.learner_id=op.learner_id;
  courses:=courses||jsonb_build_array(c||jsonb_build_object('records',coalesce(c->'records','{}')||jsonb_build_object('course_document_edits',rows)));
 END LOOP;
 RETURN result||jsonb_build_object('courses',courses);
END $$;
REVOKE ALL ON FUNCTION snapshot_learning_data_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'snapshot_learning_data_before_document_edits_v1(uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION snapshot_learning_data_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
