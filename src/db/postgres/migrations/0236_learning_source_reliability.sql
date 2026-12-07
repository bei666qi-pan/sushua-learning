-- Source capacity is meaningful only after reliable recognition. Published versions stay immutable.
CREATE FUNCTION document_ocr_issue_pages_v1(p_version uuid)
RETURNS TABLE(page_number integer,budget_limited boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH issues AS (
  SELECT b.page_number,coalesce(b.enhancement_error IN('enhanced_ocr_budget_exceeded','enhanced_ocr_page_limit','parse_budget_exceeded'),false) AS budget_limited
  FROM document_ocr_basic_results b
  LEFT JOIN document_ocr_enhancements e USING(document_version_id,page_number)
  WHERE b.document_version_id=p_version AND (b.risk IS NOT NULL OR b.enhancement_error IS NOT NULL) AND e.state IS DISTINCT FROM 'settled'
  UNION ALL
  SELECT pg.page_number,false
  FROM pages pg JOIN blocks b ON b.page_id=pg.id AND b.deleted_at IS NULL
  JOIN document_versions v ON v.id=pg.document_version_id
  CROSS JOIN document_ocr_policy policy
  WHERE v.id=p_version AND policy.id AND b.confidence>0
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(v.parse_coverage->'pages','[]'::jsonb)) coverage
    WHERE (coverage->>'pageNumber')::integer=pg.page_number AND coverage->>'status'='ocr')
   AND NOT EXISTS(SELECT 1 FROM document_ocr_basic_results r WHERE r.document_version_id=p_version AND r.page_number=pg.page_number)
  GROUP BY pg.page_number,policy.low_confidence,policy.low_confidence_ratio
  HAVING sum(length(regexp_replace(coalesce(b.text,b.markdown,''),'\s','','g'))) FILTER(WHERE b.confidence<policy.low_confidence)
   >=policy.low_confidence_ratio*greatest(1,sum(length(regexp_replace(coalesce(b.text,b.markdown,''),'\s','','g'))))
 ) SELECT issues.page_number,bool_or(issues.budget_limited) FROM issues GROUP BY issues.page_number;
$$;
REVOKE ALL ON FUNCTION document_ocr_issue_pages_v1(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION read_document_ocr_notice_v1(p_version uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE notice jsonb;BEGIN
 IF NOT EXISTS(SELECT 1 FROM document_versions v JOIN workspace_members m ON m.workspace_id=v.workspace_id AND m.learner_id=app_current_learner_id() WHERE v.id=p_version) THEN RAISE EXCEPTION 'ocr_review_not_found';END IF;
 SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('pageCount',count(*),'budgetLimited',bool_or(budget_limited)) END INTO notice FROM document_ocr_issue_pages_v1(p_version);
 RETURN notice;
END $$;

CREATE OR REPLACE FUNCTION console_preparation_source_complete_v1(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM learning_preparations p JOIN document_versions v ON v.id=p.document_version_id
 WHERE p.id=p_id AND p.document_kind='material' AND v.status='ready'
 AND coalesce((v.parse_coverage->>'complete')::boolean,true)
 AND NOT EXISTS(SELECT 1 FROM document_ocr_issue_pages_v1(v.id))
 AND p.state IN('partial','complete') AND p.error_code IN('insufficient_grounding','content_insufficient','candidate_exhausted')
 AND p.target_count>0 AND p.target_count<coalesce(p.target_questions,p.target_count)
 AND (SELECT count(DISTINCT question_version_id) FROM learning_generation_items WHERE preparation_id=p.id AND question_version_id IS NOT NULL)>=p.target_count
 AND EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id)
 AND NOT EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id AND (b.state<>'complete' OR b.error_code IS NOT NULL)))
$$;
