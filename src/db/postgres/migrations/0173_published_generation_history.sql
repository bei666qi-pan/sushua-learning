-- Deduplicate against published question history without exposing draft stems.
-- Historical versions of ready questions still participate, including questions
-- removed from practice; neither their versions nor response records are changed.
CREATE OR REPLACE FUNCTION load_question_generation_input_v1(p_job uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; history jsonb;
BEGIN
 result:=load_question_generation_input_before_rounds_v2(p_job);
 SELECT coalesce(jsonb_agg(stem ORDER BY stem),'[]'::jsonb) INTO history FROM (
   SELECT DISTINCT v.stem FROM question_versions v
   JOIN questions q ON q.id=v.question_id AND q.workspace_id=v.workspace_id
   JOIN question_sources s ON s.question_version_id=v.id AND s.workspace_id=v.workspace_id
   WHERE q.status='ready'
     AND v.workspace_id=(result->>'workspaceId')::uuid
     AND s.document_version_id=(result->>'documentVersionId')::uuid
 ) existing;
 RETURN result||jsonb_build_object('excludedQuestions',history);
END $$;
