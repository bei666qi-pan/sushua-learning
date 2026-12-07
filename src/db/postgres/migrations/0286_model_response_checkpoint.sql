-- Provider results are private evidence, saved before downstream validation/publication.
ALTER TABLE ai_budget_reservations ADD COLUMN output jsonb;
CREATE FUNCTION save_model_response_v2(p_job uuid,p_attempt integer,p_id uuid,p_output jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE job_type text;prior jsonb;BEGIN
 SELECT type::text INTO job_type FROM jobs WHERE id=p_job;PERFORM assert_job_attempt_v1(p_job,p_attempt,job_type);
 IF p_output IS NULL OR octet_length(p_output::text)>2000000 THEN RAISE EXCEPTION 'invalid_model_response';END IF;
 SELECT output INTO prior FROM ai_budget_reservations WHERE id=p_id AND job_id=p_job AND job_attempt=p_attempt FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'model_invocation_unavailable';END IF;
 IF prior IS NOT NULL AND prior IS DISTINCT FROM p_output THEN RAISE EXCEPTION 'model_response_conflict';END IF;
 UPDATE ai_budget_reservations SET output=p_output WHERE id=p_id;
END $$;
REVOKE ALL ON FUNCTION save_model_response_v2(uuid,integer,uuid,jsonb) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION save_model_response_v2(uuid,integer,uuid,jsonb) TO %I',r.rolname);END LOOP;END $$;
-- These are backend safety ceilings. Each v2 request narrows output by feature,
-- real input size and available energy before a paid call is dispatched.
UPDATE ai_model_budget_policies SET max_output_tokens=greatest(max_output_tokens,16384),version=version+1 WHERE task_type IN('question.generate','flashcards.generate','explanation.generate');
