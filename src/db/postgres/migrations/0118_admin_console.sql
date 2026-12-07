-- Additive console objects; never grant learner roles access to admin data.
CREATE TABLE console_feedback (
 feedback_id uuid PRIMARY KEY REFERENCES user_feedback(id), status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','resolved')),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=2000),issue text NOT NULL DEFAULT '' CHECK(length(issue)<=200),version integer NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE console_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,action text NOT NULL,target text NOT NULL,details jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX console_audit_time ON console_audit(created_at DESC,id DESC);
CREATE TABLE console_settings(id boolean PRIMARY KEY DEFAULT true CHECK(id),version integer NOT NULL DEFAULT 0,analytics_enabled boolean NOT NULL DEFAULT false);
INSERT INTO console_settings DEFAULT VALUES;
CREATE TABLE console_budget_versions(scope text PRIMARY KEY,version integer NOT NULL);
CREATE TABLE console_daily_metrics(day date NOT NULL,source text NOT NULL,metrics jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(day,source));
CREATE TABLE console_retries(original_job_id uuid PRIMARY KEY REFERENCES jobs(id),request_key uuid NOT NULL,new_job_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON console_feedback,console_audit,console_settings,console_budget_versions,console_daily_metrics,console_retries FROM PUBLIC;

CREATE FUNCTION console_read_v1(p_kind text,p_days integer,p_page integer,p_state text,p_type text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; since timestamptz; today date:=(now() AT TIME ZONE 'Asia/Shanghai')::date; off integer;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) OR p_page IS NULL OR p_page NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'invalid_console_range'; END IF;
 since:=(today-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai';off:=(p_page-1)*20;
 IF p_kind IN ('overview','learning') THEN
  IF EXISTS(SELECT 1 FROM learners WHERE merged_into_id IS NOT NULL) THEN RAISE EXCEPTION 'retention_identity_merge_pending'; END IF;
  WITH events AS (SELECT a.learner_id,r.answered_at AS at FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id UNION ALL SELECT learner_id,reviewed_at FROM review_logs), firsts AS(SELECT learner_id,min(at) AS first_at FROM events WHERE at<=now() GROUP BY learner_id)
  SELECT jsonb_build_object('learners',(SELECT count(DISTINCT learner_id) FROM events WHERE at>=since AND at<=now()),'newLearners',(SELECT count(*) FROM firsts WHERE first_at>=since),'answers',(SELECT count(*) FROM responses WHERE answered_at>=since AND answered_at<=now()),'reviews',(SELECT count(*) FROM review_logs WHERE reviewed_at>=since AND reviewed_at<=now()),'objectiveCorrect',(SELECT count(*) FROM responses WHERE answered_at>=since AND answered_at<=now() AND correctness='correct'),'selfAssessment',NULL,'selfAssessmentState','not_connected','pendingFeedback',(SELECT count(*) FROM user_feedback f LEFT JOIN console_feedback c ON c.feedback_id=f.id WHERE coalesce(c.status,'pending')<>'resolved'),'failedJobs',(SELECT count(*) FROM jobs WHERE requested_at>=since AND state IN('failed','dead_lettered')),'pendingJobs',(SELECT count(*) FROM jobs WHERE state IN('queued','running','cancel_requested')),'from',since,'asOf',now()) INTO result;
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

CREATE FUNCTION console_feedback_v1(p_id uuid,p_version integer,p_status text,p_note text,p_issue text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r console_feedback%ROWTYPE;
BEGIN
 IF p_status IS NULL OR p_status NOT IN('pending','processing','resolved') OR p_version IS NULL OR p_version<0 OR p_note IS NULL OR length(p_note)>2000 OR p_issue IS NULL OR length(p_issue)>200 THEN RAISE EXCEPTION 'invalid_feedback'; END IF;
 PERFORM 1 FROM user_feedback WHERE id=p_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'feedback_not_found'; END IF;
 INSERT INTO console_feedback(feedback_id) VALUES(p_id) ON CONFLICT DO NOTHING;
 SELECT * INTO r FROM console_feedback WHERE feedback_id=p_id FOR UPDATE;
 IF r.version<>p_version THEN RAISE EXCEPTION 'feedback_version_conflict'; END IF;
 UPDATE console_feedback SET status=p_status,note=p_note,issue=p_issue,version=version+1,updated_at=now() WHERE feedback_id=p_id RETURNING * INTO r;
 INSERT INTO console_audit(action,target,details) VALUES('feedback.update',p_id::text,jsonb_build_object('status',p_status,'version',r.version));
 RETURN to_jsonb(r);
END;$$;
REVOKE ALL ON FUNCTION console_feedback_v1(uuid,integer,text,text,text) FROM PUBLIC;

CREATE FUNCTION console_settings_v1(p_version integer,p_enabled boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r console_settings%ROWTYPE;
BEGIN
 SELECT * INTO r FROM console_settings FOR UPDATE;
 IF p_version IS NULL OR p_enabled IS NULL THEN RAISE EXCEPTION 'invalid_settings'; END IF;
 IF r.version<>p_version THEN RAISE EXCEPTION 'settings_version_conflict';END IF;
 UPDATE console_settings SET analytics_enabled=p_enabled,version=version+1 RETURNING * INTO r;
 INSERT INTO console_audit(action,target,details) VALUES('analytics.update','site',jsonb_build_object('enabled',p_enabled,'version',r.version));
 RETURN jsonb_build_object('version',r.version,'analyticsEnabled',r.analytics_enabled,'retentionDays',90);
END;$$;
REVOKE ALL ON FUNCTION console_settings_v1(integer,boolean) FROM PUBLIC;

CREATE FUNCTION console_budget_v1(p_scope text,p_cost numeric,p_version integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v integer;old_cost numeric;
BEGIN
 IF p_scope IS NULL OR p_scope NOT IN('site','learner','function','task') OR p_cost IS NULL OR p_cost<0 OR p_cost>100000 OR p_version IS NULL OR p_version<0 THEN RAISE EXCEPTION 'invalid_budget';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('console-budget:'||p_scope,0));
 SELECT limit_cost INTO old_cost FROM ai_budget_limits WHERE scope=p_scope FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'budget_not_found';END IF;
 SELECT version INTO v FROM console_budget_versions WHERE scope=p_scope;v:=coalesce(v,0);
 IF v<>p_version THEN RAISE EXCEPTION 'budget_version_conflict';END IF;
 UPDATE ai_budget_limits SET limit_cost=p_cost WHERE scope=p_scope;
 INSERT INTO console_budget_versions VALUES(p_scope,v+1) ON CONFLICT(scope) DO UPDATE SET version=excluded.version;
 INSERT INTO console_audit(action,target,details) VALUES('budget.update',p_scope,jsonb_build_object('before',old_cost,'after',p_cost,'version',v+1));
 RETURN jsonb_build_object('scope',p_scope,'limitCost',p_cost,'version',v+1);
END;$$;
REVOKE ALL ON FUNCTION console_budget_v1(text,numeric,integer) FROM PUBLIC;

-- Only document.parse has an established safe replay contract. Other task
-- types remain inspectable until their authorization/consent can be rechecked.
CREATE FUNCTION console_retry_v1(p_job uuid,p_key uuid,p_new uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;asset uuid;result jsonb;previous console_retries%ROWTYPE;old_identity text;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'job_not_found';END IF;
 SELECT * INTO previous FROM console_retries WHERE original_job_id=p_job;
 IF FOUND THEN SELECT to_jsonb(x) INTO result FROM jobs x WHERE x.id=previous.new_job_id;RETURN result;END IF;
 IF j.type<>'document.parse' OR j.state NOT IN('failed','dead_lettered') THEN RAISE EXCEPTION 'retry_blocked';END IF;
 -- Never replay jobs with uncertain paid charges, withdrawn consent, deleted
 -- workspace or removed membership. Parsing worker retains its normal gates.
 IF EXISTS(SELECT 1 FROM ai_budget_reservations WHERE job_id=p_job AND state IN('reserved','unknown')) THEN RAISE EXCEPTION 'retry_blocked';END IF;
 IF NOT EXISTS(SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id WHERE w.id=j.workspace_id AND w.deleted_at IS NULL AND m.learner_id=j.learner_id AND m.role IN('owner','editor')) THEN RAISE EXCEPTION 'retry_blocked';END IF;
 SELECT sa.id INTO asset FROM source_assets sa JOIN document_versions v ON v.id=sa.document_version_id WHERE v.id=j.resource_id AND sa.kind='original' AND sa.upload_state='uploaded' AND sa.scan_status='clean' AND sa.sha256=sa.scanned_sha256 LIMIT 1;
 IF asset IS NULL THEN RAISE EXCEPTION 'retry_blocked';END IF;
 old_identity:=current_setting('app.learner_id',true);PERFORM set_config('app.learner_id',j.learner_id::text,true);
 result:=reparse_uploaded_document_v1(asset,'admin:'||p_key::text,p_new,p_new);
 PERFORM set_config('app.learner_id',coalesce(old_identity,''),true);
 INSERT INTO console_retries(original_job_id,request_key,new_job_id) VALUES(p_job,p_key,(result->>'id')::uuid);
 INSERT INTO console_audit(action,target,details) VALUES('task.retry',p_job::text,jsonb_build_object('newJobId',result->>'id'));
 RETURN result;
END;$$;
REVOKE ALL ON FUNCTION console_retry_v1(uuid,uuid,uuid) FROM PUBLIC;
