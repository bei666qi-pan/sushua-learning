-- A question can change type across versions. Only current versions have a
-- trustworthy type; retain the legacy stem-only history for older versions.
CREATE OR REPLACE FUNCTION load_question_generation_input_v1(p_job uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; history jsonb; details jsonb;
BEGIN
 result:=load_question_generation_input_before_rounds_v2(p_job);
 SELECT coalesce(jsonb_agg(stem ORDER BY stem),'[]'::jsonb) INTO history FROM (
   SELECT DISTINCT v.stem FROM question_versions v
   JOIN questions q ON q.id=v.question_id AND q.workspace_id=v.workspace_id
   JOIN question_sources s ON s.question_version_id=v.id AND s.workspace_id=v.workspace_id
   WHERE q.status='ready' AND v.workspace_id=(result->>'workspaceId')::uuid
     AND s.document_version_id=(result->>'documentVersionId')::uuid
 ) existing;
 SELECT coalesce(jsonb_agg(jsonb_build_object('stem',stem,'type',type) ORDER BY stem,type),'[]'::jsonb) INTO details FROM (
   SELECT DISTINCT v.stem,q.type::text AS type FROM question_versions v
   JOIN questions q ON q.id=v.question_id AND q.workspace_id=v.workspace_id AND q.current_version_id=v.id
   JOIN question_sources s ON s.question_version_id=v.id AND s.workspace_id=v.workspace_id
   WHERE q.status='ready' AND v.workspace_id=(result->>'workspaceId')::uuid
     AND s.document_version_id=(result->>'documentVersionId')::uuid
   ORDER BY v.stem,q.type::text LIMIT 100
 ) existing;
 RETURN result||jsonb_build_object('excludedQuestions',history,'excludedQuestionDetails',details);
END $$;
