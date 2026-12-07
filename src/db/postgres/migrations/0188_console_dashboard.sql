-- Reporting only: preserve business state and record explicit course dependencies.
CREATE TABLE console_course_dependencies (
 course_id uuid NOT NULL REFERENCES course_jobs(id) ON DELETE CASCADE,
 preparation_id uuid NOT NULL REFERENCES learning_preparations(id) ON DELETE CASCADE,
 owned boolean NOT NULL DEFAULT false,
 PRIMARY KEY(course_id,preparation_id)
);
ALTER TABLE console_course_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE console_course_dependencies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON console_course_dependencies FROM PUBLIC;
CREATE FUNCTION link_console_course_preparation_v1(p_course uuid,p_preparation uuid,p_owned boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM course_jobs c JOIN learning_preparations p ON p.workspace_id=c.workspace_id AND p.learner_id=c.learner_id WHERE c.id=p_course AND p.id=p_preparation AND c.learner_id=app_current_learner_id() AND c.kind='recording') THEN RAISE EXCEPTION 'invalid_course_dependency'; END IF;
 INSERT INTO console_course_dependencies VALUES(p_course,p_preparation,p_owned) ON CONFLICT(course_id,preparation_id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION link_console_course_preparation_v1(uuid,uuid,boolean) FROM PUBLIC;

CREATE FUNCTION console_request_state_v2(s text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE s WHEN 'succeeded' THEN 'complete' WHEN 'partially_succeeded' THEN 'partial' WHEN 'dead_lettered' THEN 'failed' WHEN 'waiting' THEN 'queued' WHEN 'cancel_requested' THEN 'running' WHEN 'ready' THEN 'complete' WHEN 'uploading' THEN 'queued' WHEN 'scan_pending' THEN 'queued' WHEN 'parsing' THEN 'running' ELSE s END
$$;
REVOKE ALL ON FUNCTION console_request_state_v2(text) FROM PUBLIC;

CREATE FUNCTION console_requests_v2(p_from timestamptz,p_to timestamptz)
RETURNS TABLE(id uuid,source text,module text,title text,state text,"createdAt" timestamptz,"updatedAt" timestamptz,"resourceId" uuid,"errorCode" text,children jsonb,coverage text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH cards AS (
  SELECT j.*,c.id AS parent FROM jobs j LEFT JOIN course_jobs c ON j.workspace_id=c.workspace_id AND j.learner_id=c.learner_id AND j.idempotency_key=c.id::text||':cards:'||split_part(j.idempotency_key,':cards:',2)
  WHERE j.type='flashcards.generate'
 ), course_children AS (
  SELECT c.id AS course_id,p.id,'preparation'::text AS source,console_request_state_v2(p.state) AS state FROM course_jobs c JOIN console_course_dependencies dep ON dep.course_id=c.id JOIN learning_preparations p ON p.id=dep.preparation_id
  UNION ALL SELECT parent,id,'flashcards',console_request_state_v2(state::text) FROM cards WHERE parent IS NOT NULL
 ), course_rows AS (
  SELECT c.*,a.id AS artifact_id,a.body,coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'source',x.source,'state',x.state)) FROM course_children x WHERE x.course_id=c.id),'[]'::jsonb) AS child_rows,
   CASE WHEN c.kind='recording' AND c.state='complete' AND (a.body->'followUps'->'preparationIds' IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(coalesce(a.body->'followUps'->'preparationIds','[]'::jsonb)) x WHERE NOT EXISTS(SELECT 1 FROM console_course_dependencies dep WHERE dep.course_id=c.id AND dep.preparation_id::text=x.value))) THEN false ELSE true END AS linked
  FROM course_jobs c LEFT JOIN course_artifacts a ON a.id=c.result OR (c.result IS NULL AND a.id=c.id)
  WHERE c.created_at>=p_from AND c.created_at<p_to AND NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.job_id=c.id)
 ), requests AS (
  SELECT p.id,'preparation'::text AS source,CASE WHEN p.document_kind='questions' THEN 'questions' ELSE 'material' END AS module,d.filename||CASE WHEN p.round_number>0 THEN ' · 继续出题' ELSE '' END AS title,
   CASE WHEN p.document_kind='auto' THEN 'unknown' ELSE console_request_state_v2(p.state) END AS state,p.created_at,p.updated_at,p.document_version_id AS resource_id,p.error_code,
   coalesce((SELECT jsonb_agg(jsonb_build_object('id',j.id,'source','task','state',console_request_state_v2(j.state::text),'type',j.type)) FROM jobs j WHERE j.id IN(SELECT b.job_id FROM learning_batches b WHERE b.preparation_id=p.id)),'[]'::jsonb) AS children,
   CASE WHEN p.document_kind='auto' THEN '历史用途未确认，未计入完成率' ELSE '一次用户请求；内部批次与重试不重复计数' END AS coverage
  FROM learning_preparations p JOIN document_versions v ON v.id=p.document_version_id JOIN documents d ON d.id=v.document_id
  WHERE p.created_at>=p_from AND p.created_at<p_to AND NOT EXISTS(SELECT 1 FROM console_course_dependencies dep WHERE dep.preparation_id=p.id AND dep.owned)
  UNION ALL
  SELECT c.id,'course',c.kind,coalesce(c.body->>'title',CASE c.kind WHEN 'recording' THEN '课堂录音整理' WHEN 'note' THEN '课程笔记' WHEN 'chat' THEN '课程答疑' WHEN 'audio' THEN '音频总结' ELSE '链接导入' END),
   CASE WHEN NOT c.linked THEN 'unknown'
    WHEN c.state='cancelled' THEN 'cancelled'
    WHEN c.state='failed' THEN CASE WHEN c.artifact_id IS NULL THEN 'failed' ELSE 'partial' END
    WHEN c.state IN('queued','running') THEN c.state
    WHEN EXISTS(SELECT 1 FROM course_children x WHERE x.course_id=c.id AND x.state IN('running','queued')) THEN 'running'
    WHEN EXISTS(SELECT 1 FROM course_children x WHERE x.course_id=c.id AND x.state='paused') THEN 'paused'
    WHEN EXISTS(SELECT 1 FROM course_children x WHERE x.course_id=c.id AND x.state<>'complete') THEN 'partial' ELSE 'complete' END,
   c.created_at,c.updated_at,c.workspace_id,c.error,c.child_rows,
   CASE WHEN NOT c.linked THEN '历史录音缺少明确的出题关联，未计入完成率' ELSE CASE WHEN c.artifact_id IS NOT NULL THEN '已有成果已保存；完整完成包含后续题目和闪卡' ELSE '按一次课程请求统计' END END
  FROM course_rows c
  UNION ALL
  SELECT j.id,'flashcards','flashcards','闪卡生成',CASE WHEN j.idempotency_key LIKE '%:cards:%' AND j.parent IS NULL THEN 'unknown' ELSE console_request_state_v2(j.state::text) END,j.requested_at,j.updated_at,j.resource_id,j.error_code,'[]'::jsonb,'独立闪卡请求；自动衍生闪卡归入课程请求'
  FROM cards j WHERE j.parent IS NULL AND j.requested_at>=p_from AND j.requested_at<p_to
  UNION ALL
  SELECT d.id,'document',CASE WHEN d.manual_mode='question_bank' THEN 'questions' ELSE 'material' END,d.filename,CASE WHEN d.parse_status='ready' THEN 'complete' ELSE console_request_state_v2(d.parse_status::text) END,d.created_at,d.updated_at,v.id,v.error_code,'[]'::jsonb,'资料导入；已有学习准备请求时仅在对应请求中计数'
  FROM documents d LEFT JOIN document_versions v ON v.id=d.current_version_id
  WHERE d.created_at>=p_from AND d.created_at<p_to AND d.deleted_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM learning_preparations p JOIN document_versions pv ON pv.id=p.document_version_id WHERE pv.document_id=d.id)
   AND NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.document_version_id=v.id)
  UNION ALL
  SELECT b.id,'link','link',b.title,
   CASE WHEN NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.batch_id=b.id) THEN 'unknown'
    WHEN EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.batch_id=b.id AND e.stage NOT IN('complete','failed','cancelled')) THEN 'running'
    WHEN NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.batch_id=b.id AND e.stage<>'complete') THEN 'complete'
    WHEN EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.batch_id=b.id AND e.stage='complete') THEN 'partial'
    WHEN NOT EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.batch_id=b.id AND e.stage<>'cancelled') THEN 'cancelled' ELSE 'failed' END,
   b.created_at,coalesce((SELECT max(e.updated_at) FROM course_link_episodes e WHERE e.batch_id=b.id),b.created_at),b.workspace_id,NULL,
   coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'source','episode','title',e.title,'state',CASE WHEN e.stage IN('complete','failed','cancelled') THEN e.stage ELSE 'running' END)) FROM course_link_episodes e WHERE e.batch_id=b.id),'[]'::jsonb),'一次链接导入；分集不重复计数'
  FROM course_link_batches b WHERE b.created_at>=p_from AND b.created_at<p_to
 ) SELECT * FROM requests
$$;
REVOKE ALL ON FUNCTION console_requests_v2(timestamptz,timestamptz) FROM PUBLIC;

CREATE FUNCTION console_business_v2(p_days integer,p_page integer,p_state text,p_type text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz; stamp timestamptz:=now(); result jsonb;
BEGIN
 IF p_days NOT IN(1,7,30,90) OR p_page NOT BETWEEN 1 AND 5000 OR p_state NOT IN('','complete','partial','failed','running','queued','paused','cancelled','unknown') THEN RAISE EXCEPTION 'invalid_business_query'; END IF;
 IF (p_id IS NULL AND p_type NOT IN('','material','questions','courses','flashcards','note','recording','audio','chat','link')) OR (p_id IS NOT NULL AND p_type NOT IN('preparation','course','flashcards','document','link')) THEN RAISE EXCEPTION 'invalid_business_type'; END IF;
 since:=((stamp AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai';
 WITH all_rows AS MATERIALIZED(SELECT * FROM console_requests_v2(CASE WHEN p_id IS NULL THEN since ELSE '-infinity'::timestamptz END,stamp) r WHERE (p_id IS NOT NULL AND r.id=p_id AND r.source=p_type) OR (p_id IS NULL AND (p_type='' OR r.module=p_type OR (p_type='courses' AND r.source IN('course','link'))))),
 filtered AS(SELECT * FROM all_rows WHERE p_state='' OR state=p_state),
 summary AS(SELECT count(*) AS total,count(*) FILTER(WHERE state='complete') AS complete,count(*) FILTER(WHERE state='partial') AS partial,count(*) FILTER(WHERE state='failed') AS failed,count(*) FILTER(WHERE state='queued') AS queued,count(*) FILTER(WHERE state='running') AS running,count(*) FILTER(WHERE state='paused') AS paused,count(*) FILTER(WHERE state='cancelled') AS cancelled,count(*) FILTER(WHERE state='unknown') AS unknown,count(*) FILTER(WHERE state IN('complete','partial','failed')) AS samples,count(*) FILTER(WHERE state='complete')::numeric/nullif(count(*) FILTER(WHERE state IN('complete','partial','failed')),0) AS "completionRate" FROM all_rows),
 modules AS(SELECT module,count(*) AS total,count(*) FILTER(WHERE state='complete') AS complete,count(*) FILTER(WHERE state='partial') AS partial,count(*) FILTER(WHERE state='failed') AS failed,count(*) FILTER(WHERE state IN('queued','running','paused')) AS pending,count(*) FILTER(WHERE state='unknown') AS unknown FROM all_rows GROUP BY module),
 buckets AS(SELECT generate_series(date_trunc(CASE WHEN p_days=1 THEN 'hour' ELSE 'day' END,since AT TIME ZONE 'Asia/Shanghai'),date_trunc(CASE WHEN p_days=1 THEN 'hour' ELSE 'day' END,stamp AT TIME ZONE 'Asia/Shanghai'),CASE WHEN p_days=1 THEN interval '1 hour' ELSE interval '1 day' END) AS at),
 trend AS(SELECT b.at,count(r.id) AS total,count(r.id) FILTER(WHERE r.state='complete') AS complete,count(r.id) FILTER(WHERE r.state='partial') AS partial,count(r.id) FILTER(WHERE r.state='failed') AS failed FROM buckets b LEFT JOIN all_rows r ON date_trunc(CASE WHEN p_days=1 THEN 'hour' ELSE 'day' END,r."createdAt" AT TIME ZONE 'Asia/Shanghai')=b.at GROUP BY b.at)
 SELECT jsonb_build_object('from',since,'asOf',stamp,'timeZone','Asia/Shanghai','page',p_page,'pageSize',20,'total',(SELECT count(*) FROM filtered),'summary',(SELECT to_jsonb(s) FROM summary s),'modules',coalesce((SELECT jsonb_agg(m ORDER BY module) FROM modules m),'[]'::jsonb),'trend',coalesce((SELECT jsonb_agg(t ORDER BY at) FROM trend t),'[]'::jsonb),'items',coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM filtered ORDER BY "createdAt" DESC,id DESC LIMIT 20 OFFSET (p_page-1)*20) x),'[]'::jsonb),'coverage','按提交时间统计当前结果；部分完成单列；取消、暂停、运行与关联不完整不进入完成率分母') INTO result;
 IF p_id IS NOT NULL AND (result->>'total')::int=0 THEN RAISE EXCEPTION 'business_not_found'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_business_v2(integer,integer,text,text,uuid) FROM PUBLIC;

CREATE FUNCTION console_learning_v2(p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH RECURSIVE identities(id,canonical_id) AS(SELECT id,id FROM learners WHERE merged_into_id IS NULL UNION ALL SELECT l.id,i.canonical_id FROM learners l JOIN identities i ON l.merged_into_id=i.id),
 events AS(SELECT i.canonical_id AS learner_id,e.at FROM (SELECT a.learner_id,r.answered_at AS at FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id UNION ALL SELECT learner_id,reviewed_at FROM review_logs) e JOIN identities i ON i.id=e.learner_id WHERE e.at<p_to),
 firsts AS(SELECT learner_id,min(at) AS at FROM events GROUP BY learner_id),
 buckets AS(SELECT generate_series(date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_from AT TIME ZONE 'Asia/Shanghai'),date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_to AT TIME ZONE 'Asia/Shanghai'),CASE WHEN p_to-p_from<=interval '1 day' THEN interval '1 hour' ELSE interval '1 day' END) AS at)
 SELECT jsonb_build_object('learners',(SELECT count(DISTINCT learner_id) FROM events WHERE at>=p_from),'newLearners',(SELECT count(*) FROM firsts WHERE at>=p_from),'answers',(SELECT count(*) FROM responses WHERE answered_at>=p_from AND answered_at<p_to),'reviews',(SELECT count(*) FROM review_logs WHERE reviewed_at>=p_from AND reviewed_at<p_to),'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'learners',(SELECT count(DISTINCT learner_id) FROM events e WHERE e.at>=p_from AND date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,e.at AT TIME ZONE 'Asia/Shanghai')=b.at),'newLearners',(SELECT count(*) FROM firsts f WHERE f.at>=p_from AND date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,f.at AT TIME ZONE 'Asia/Shanghai')=b.at)) ORDER BY b.at) FROM buckets b),'from',p_from,'asOf',p_to,'coverage','已保存作答或闪卡复习；合并身份去重；各日人数不能相加作为期间去重人数')
$$;
REVOKE ALL ON FUNCTION console_learning_v2(timestamptz,timestamptz) FROM PUBLIC;

CREATE FUNCTION console_costs_v2(p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ledger AS(SELECT * FROM ai_budget_reservations WHERE created_at>=p_from AND created_at<p_to),
 buckets AS(SELECT generate_series(date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_from AT TIME ZONE 'Asia/Shanghai'),date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_to AT TIME ZONE 'Asia/Shanghai'),CASE WHEN p_to-p_from<=interval '1 day' THEN interval '1 hour' ELSE interval '1 day' END) AS at)
 SELECT jsonb_build_object('recorded',coalesce((SELECT sum(actual_cost) FROM ledger WHERE state='settled'),0),'reserved',coalesce((SELECT sum(reserved_cost) FROM ledger WHERE state IN('reserved','unknown')),0),'unknown',(SELECT count(*) FROM ledger WHERE state='unknown'),'calls',(SELECT count(*) FROM ledger),'courseUnpriced',(SELECT count(*) FROM course_jobs WHERE created_at>=p_from AND created_at<p_to AND usage IS NOT NULL),'parsing',(SELECT jsonb_build_object('cost',coalesce(sum(cost) FILTER(WHERE state='settled'),0),'calls',count(*),'unknown',count(*) FILTER(WHERE state='unknown'),'pages',coalesce(sum(billed_pages) FILTER(WHERE state='settled'),0)) FROM document_parse_usage WHERE created_at>=p_from AND created_at<p_to),'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'cost',coalesce((SELECT sum(actual_cost) FROM ledger l WHERE l.state='settled' AND date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,l.created_at AT TIME ZONE 'Asia/Shanghai')=b.at),0)) ORDER BY b.at) FROM buckets b),'from',p_from,'asOf',p_to,'coverage','仅模型预算账本已结算金额；解析按页费用与历史估算另列；课程用量未逐条核价，不合并为全站账单')
$$;
REVOKE ALL ON FUNCTION console_costs_v2(timestamptz,timestamptz) FROM PUBLIC;

CREATE FUNCTION console_business_previous_v2(p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('samples',count(*) FILTER(WHERE state IN('complete','partial','failed')),'completionRate',count(*) FILTER(WHERE state='complete')::numeric/nullif(count(*) FILTER(WHERE state IN('complete','partial','failed')),0)) FROM console_requests_v2(p_from,p_to)
$$;
REVOKE ALL ON FUNCTION console_business_previous_v2(timestamptz,timestamptz) FROM PUBLIC;

-- Expand supported historical windows in a NEW migration, never edit installed migrations.
DO $$ DECLARE sig text; definition text; r record; BEGIN
 FOREACH sig IN ARRAY ARRAY['admin_operations_base_v1(integer)','admin_operations_before_events_v1(integer)','admin_experience_signals_v1(integer)','admin_operations_v1(integer)','admin_learning_stay_v1(integer)','admin_presence_v1(text,integer,text,integer)','console_read_v1(text,integer,integer,text,text,uuid)','console_read_before_observability_v1(text,integer,integer,text,text,uuid)','console_read_before_experience_v1(text,integer,integer,text,text,uuid)'] LOOP
  IF to_regprocedure(sig) IS NOT NULL THEN
   definition:=pg_get_functiondef(to_regprocedure(sig));
   definition:=replace(replace(replace(replace(replace(definition,'(1, 7, 30)','(1, 7, 30, 90)'),'(1,7,30)','(1,7,30,90)'),'least(p_days, 30)','p_days'),'least(p_days,30)','p_days'),'''UTC''','''Asia/Shanghai''');
   EXECUTE definition;
  END IF;
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_business_v2(integer,integer,text,text,uuid),console_learning_v2(timestamptz,timestamptz),console_costs_v2(timestamptz,timestamptz),console_business_previous_v2(timestamptz,timestamptz) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_v1()','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION link_console_course_preparation_v1(uuid,uuid,boolean) TO %I',r.rolname);
 END LOOP;
END $$;
