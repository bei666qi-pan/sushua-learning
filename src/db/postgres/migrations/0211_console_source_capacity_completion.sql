-- Fulfilling the available source capacity is an expected result, not a delivery fault.
CREATE FUNCTION console_preparation_source_complete_v1(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM learning_preparations p WHERE p.id=p_id AND p.document_kind='material'
 AND p.state IN('partial','complete') AND p.error_code IN('insufficient_grounding','content_insufficient','candidate_exhausted')
 AND p.target_count>0 AND p.target_count<coalesce(p.target_questions,p.target_count)
 AND (SELECT count(DISTINCT question_version_id) FROM learning_generation_items WHERE preparation_id=p.id AND question_version_id IS NOT NULL)>=p.target_count
 AND EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id AND (b.state<>'complete' OR b.error_code IS NOT NULL)))
$$;
REVOKE ALL ON FUNCTION console_preparation_source_complete_v1(uuid) FROM PUBLIC;
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,'ELSE console_request_state_v2(p.state) END AS state',
 'WHEN console_preparation_source_complete_v1(p.id) THEN ''complete'' ELSE console_request_state_v2(p.state) END AS state');
 IF definition=previous THEN RAISE EXCEPTION 'console_source_completion_not_updated'; END IF;
 EXECUTE definition;
 definition:=pg_get_functiondef('console_business_outcome_v2(text,uuid)'::regprocedure);previous:=definition;
 definition:=replace(definition,'RETURN coalesce(result,console_business_outcome_before_progressive_v2(p_source,p_id));',
 'RETURN coalesce(result,console_business_outcome_before_progressive_v2(p_source,p_id)) || CASE WHEN p_source=''preparation'' AND console_preparation_source_complete_v1(p_id) THEN jsonb_build_object(''sourceLimited'',true,''capacityCount'',(SELECT target_count FROM learning_preparations WHERE id=p_id)) ELSE ''{}''::jsonb END;');
 IF definition=previous THEN RAISE EXCEPTION 'console_source_outcome_not_updated'; END IF;
 EXECUTE definition;
END $$;
