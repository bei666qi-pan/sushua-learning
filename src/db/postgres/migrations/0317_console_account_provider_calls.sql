-- Match the model, metered embedding and visual receipts already included in console_costs_v2.
-- Visual plan and image stages are separate provider calls, even for the same visual_id.
CREATE OR REPLACE FUNCTION admin_user_usage_v1(p_learner uuid,p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 RETURN (WITH ids AS MATERIALIZED(SELECT id FROM console_identities_v1() WHERE canonical_id=p_learner)
 SELECT jsonb_build_object(
 'aiCalls',(SELECT count(*) FROM (
  SELECT id FROM ai_budget_reservations WHERE learner_id IN(SELECT id FROM ids) AND state='settled' AND created_at>=since AND created_at<=now()
  UNION ALL SELECT id FROM library_embedding_paid WHERE learner_id IN(SELECT id FROM ids) AND state='settled' AND created_at>=since AND created_at<=now()
  UNION ALL SELECT visual_id FROM visual_cost_reservations WHERE learner_id IN(SELECT id FROM ids) AND cost IS NOT NULL AND created_at>=since AND created_at<=now()
 ) settled_calls),
 'parsedDocuments',(SELECT count(DISTINCT resource_id) FROM jobs WHERE learner_id IN(SELECT id FROM ids) AND type='document.parse' AND state IN('succeeded','partially_succeeded') AND requested_at>=since AND requested_at<=now()),
 'answers',(SELECT count(*) FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id IN(SELECT id FROM ids) AND r.answered_at>=since AND r.answered_at<=now()),
 'reviews',(SELECT count(*) FROM review_logs WHERE learner_id IN(SELECT id FROM ids) AND reviewed_at>=since AND reviewed_at<=now()),
 'answerSeconds',(SELECT sum(r.duration_ms)::numeric/1000 FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id IN(SELECT id FROM ids) AND r.answered_at>=since AND r.answered_at<=now()),
 'source',(SELECT source FROM learner_visit_sources WHERE learner_id IN(SELECT id FROM ids) ORDER BY recorded_at LIMIT 1),
 'days',p_days,'durationBasis','submitted_answer_elapsed','aiBasis','settled_provider_calls'));
END $$;

REVOKE ALL ON FUNCTION admin_user_usage_v1(uuid,integer) FROM PUBLIC;
