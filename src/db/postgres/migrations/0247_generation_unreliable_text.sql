-- A PDF text-layer defect is not normal source-capacity completion.
CREATE OR REPLACE FUNCTION console_preparation_source_complete_v1(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM learning_preparations p JOIN document_versions v ON v.id=p.document_version_id
 WHERE p.id=p_id AND p.document_kind='material' AND v.status='ready'
 AND coalesce((v.parse_coverage->>'complete')::boolean,true)
 AND NOT EXISTS(SELECT 1 FROM document_ocr_issue_pages_v1(v.id))
 AND jsonb_array_length(coalesce(p.plan_snapshot->'unreliableSourcePages','[]'::jsonb))=0
 AND p.state IN('partial','complete') AND p.error_code IN('insufficient_grounding','content_insufficient','candidate_exhausted')
 AND p.target_count>0 AND p.target_count<coalesce(p.target_questions,p.target_count)
 AND (SELECT count(DISTINCT question_version_id) FROM learning_generation_items WHERE preparation_id=p.id AND question_version_id IS NOT NULL)>=p.target_count
 AND EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id AND (b.state<>'complete' OR b.error_code IS NOT NULL)))
$$;
