ALTER TABLE learning_preparations DROP CONSTRAINT learning_preparations_workspace_id_document_version_id_key;
ALTER TABLE learning_preparations ADD COLUMN request_key text NOT NULL DEFAULT 'initial';
ALTER TABLE learning_preparations ADD COLUMN round_number integer NOT NULL DEFAULT 0 CHECK(round_number>=0);
ALTER TABLE learning_preparations ADD CONSTRAINT learning_request_key UNIQUE(workspace_id,document_version_id,request_key);
CREATE UNIQUE INDEX learning_one_active_document ON learning_preparations(workspace_id,document_version_id) WHERE state IN ('waiting','running');
CREATE INDEX learning_document_rounds ON learning_preparations(workspace_id,document_version_id,round_number DESC);
ALTER TABLE questions ADD COLUMN excluded_from_practice boolean NOT NULL DEFAULT false;
-- Keep published records immutable; document-wide history is supplied to the local deduplicator.
ALTER FUNCTION load_question_generation_input_v1(uuid) RENAME TO load_question_generation_input_before_rounds_v2;
CREATE FUNCTION load_question_generation_input_v1(p_job uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; history jsonb;
BEGIN
 result:=load_question_generation_input_before_rounds_v2(p_job);
 SELECT coalesce(jsonb_agg(stem),'[]'::jsonb) INTO history FROM (
 SELECT DISTINCT v.stem FROM question_versions v JOIN question_sources s ON s.question_version_id=v.id
 WHERE v.workspace_id=(result->>'workspaceId')::uuid AND s.document_version_id=(result->>'documentVersionId')::uuid
 ) existing;
 RETURN result||jsonb_build_object('excludedQuestions',history);
END $$;
REVOKE ALL ON FUNCTION load_question_generation_input_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'load_question_generation_input_before_rounds_v2(uuid)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION load_question_generation_input_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
