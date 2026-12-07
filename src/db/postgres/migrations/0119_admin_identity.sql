-- Preserve canonical learner counting and optionally expose self-assessment once its business migration is installed.
CREATE OR REPLACE FUNCTION console_read_v1(p_kind text,p_days integer,p_page integer,p_state text,p_type text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; since timestamptz; today date:=(now() AT TIME ZONE 'Asia/Shanghai')::date; off integer; assessment jsonb; self_correct bigint;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) OR p_page IS NULL OR p_page NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'invalid_console_range'; END IF;
 since:=(today-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai';off:=(p_page-1)*20;
 IF p_kind IN ('overview','learning') THEN
  PERFORM admin_learning_retention_v1(today,today+1,now());
  WITH RECURSIVE identities(id,canonical_id) AS (SELECT id,id FROM learners WHERE merged_into_id IS NULL UNION ALL SELECT l.id,i.canonical_id FROM learners l JOIN identities i ON l.merged_into_id=i.id), raw_events AS (SELECT a.learner_id,r.answered_at AS at FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id UNION ALL SELECT learner_id,reviewed_at FROM review_logs), events AS (SELECT i.canonical_id AS learner_id,e.at FROM raw_events e JOIN identities i ON i.id=e.learner_id), firsts AS(SELECT learner_id,min(at) AS first_at FROM events WHERE at<=now() GROUP BY learner_id)
  SELECT jsonb_build_object('learners',(SELECT count(DISTINCT learner_id) FROM events WHERE at>=since AND at<=now()),'newLearners',(SELECT count(*) FROM firsts WHERE first_at>=since),'answers',(SELECT count(*) FROM responses WHERE answered_at>=since AND answered_at<=now()),'reviews',(SELECT count(*) FROM review_logs WHERE reviewed_at>=since AND reviewed_at<=now()),'objectiveCorrect',(SELECT count(*) FROM responses WHERE answered_at>=since AND answered_at<=now() AND correctness='correct'),'selfAssessment',NULL,'selfAssessmentState','not_connected','pendingFeedback',(SELECT count(*) FROM user_feedback f LEFT JOIN console_feedback c ON c.feedback_id=f.id WHERE coalesce(c.status,'pending')<>'resolved'),'failedJobs',(SELECT count(*) FROM jobs WHERE requested_at>=since AND state IN('failed','dead_lettered')),'pendingJobs',(SELECT count(*) FROM jobs WHERE state IN('queued','running','cancel_requested')),'from',since,'asOf',now()) INTO result;
  IF to_regclass('public.response_assessments') IS NOT NULL THEN
   EXECUTE 'SELECT jsonb_build_object(''total'',count(*),''positive'',count(*) FILTER(WHERE s.self_evaluation)),count(*) FILTER(WHERE r.correctness=''correct'') FROM public.response_assessments s JOIN public.responses r ON r.id=s.response_id WHERE r.answered_at>=$1 AND r.answered_at<=now()' INTO assessment,self_correct USING since;
   result:=result||jsonb_build_object('selfAssessment',assessment,'selfAssessmentState','ready','objectiveCorrect',(result->>'objectiveCorrect')::bigint-self_correct);
  END IF;
  RETURN result||jsonb_build_object('operations',admin_operations_v1(least(p_days,30)),'retention',admin_learning_retention_v1(today-(least(p_days,30)-1),today+1,now()));
 ELSIF p_kind='tasks' THEN
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb),'page',p_page,'pageSize',20) INTO result FROM (
   SELECT j.id,j.type,j.state,j.resource_id AS "resourceId",j.requested_at AS "createdAt",j.updated_at AS "updatedAt",j.attempt,j.max_attempts AS "maxAttempts",j.error_code AS "errorCode",j.progress,
    CASE WHEN j.state IN('succeeded','failed','dead_lettered','partially_succeeded','cancelled') THEN extract(epoch FROM j.updated_at-j.requested_at) ELSE NULL END AS "durationSeconds",
    (j.type='document.parse' AND j.state IN('failed','dead_lettered')) AS "retryCandidate"
   FROM jobs j WHERE j.requested_at>=since AND (p_id IS NULL OR j.id=p_id) AND (p_state='' OR j.state::text=p_state) AND(p_type='' OR j.type::text=p_type) ORDER BY j.requested_at DESC,j.id DESC LIMIT 21 OFFSET off
  )t;RETURN result;
 ELSIF p_kind='materials' THEN
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb),'page',p_page,'pageSize',20) INTO result FROM (
   SELECT d.id,d.filename,d.mime_type AS "mimeType",d.parse_status AS state,d.created_at AS "createdAt",v.id AS "versionId",v.page_count AS "pageCount",v.error_code AS "errorCode",v.parser,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id',j.id,'type',j.type,'state',j.state,'errorCode',j.error_code) ORDER BY j.requested_at),'[]'::jsonb) FROM jobs j WHERE j.resource_id=v.id) AS tasks
   FROM documents d LEFT JOIN document_versions v ON v.id=d.current_version_id WHERE d.deleted_at IS NULL AND d.created_at>=since AND(p_id IS NULL OR d.id=p_id) AND(p_state='' OR d.parse_status::text=p_state) AND(p_type='' OR d.mime_type=p_type) ORDER BY d.created_at DESC,d.id DESC LIMIT 21 OFFSET off
  )t;RETURN result;
 ELSIF p_kind='feedback' THEN
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb),'page',p_page,'pageSize',20) INTO result FROM (
   SELECT f.id,f.category,f.message,f.contact,f.created_at AS "createdAt",coalesce(c.status,'pending') AS status,coalesce(c.note,'') AS note,coalesce(c.issue,'') AS issue,coalesce(c.version,0) AS version
   FROM user_feedback f LEFT JOIN console_feedback c ON c.feedback_id=f.id WHERE(p_state='' OR coalesce(c.status,'pending')=p_state) ORDER BY f.created_at DESC,f.id DESC LIMIT 21 OFFSET off
  )t;RETURN result;
 ELSIF p_kind='costs' THEN
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb),'basis','recorded_reservations','coverage','PostgreSQL预算账本；旧题库费用单独展示') INTO result FROM (
   SELECT provider,model,task_type AS feature,count(*) AS calls,count(*) FILTER(WHERE state='settled') AS settled,count(*) FILTER(WHERE state='unknown') AS unknown,
   sum(actual_cost) FILTER(WHERE state='settled') AS cost,sum(reserved_cost) FILTER(WHERE state IN('reserved','unknown')) AS reserved,
   avg(extract(epoch FROM finished_at-created_at)) FILTER(WHERE finished_at IS NOT NULL) AS "durationSeconds"
   FROM ai_budget_reservations WHERE created_at>=since GROUP BY provider,model,task_type ORDER BY sum(actual_cost) DESC NULLS LAST
  )t;RETURN result;
 ELSIF p_kind='audit' THEN
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb),'page',p_page,'pageSize',20) INTO result FROM(SELECT id,action,target,details,created_at AS "createdAt" FROM console_audit ORDER BY id DESC LIMIT 21 OFFSET off)t;RETURN result;
 ELSIF p_kind='settings' THEN
  SELECT jsonb_build_object('version',version,'analyticsEnabled',analytics_enabled,'retentionDays',90) INTO result FROM console_settings;RETURN result;
 ELSIF p_kind='budgets' THEN
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('scope',l.scope,'limitCost',l.limit_cost,'currency',l.currency,'version',coalesce(v.version,0))),'[]'::jsonb)) INTO result FROM ai_budget_limits l LEFT JOIN console_budget_versions v ON v.scope=l.scope;RETURN result;
 END IF;
 RAISE EXCEPTION 'invalid_console_kind';
END;$$;
REVOKE ALL ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) FROM PUBLIC;
