-- A learning person is a canonical identity with a saved answer, a review, or
-- a successfully received aggregate of locally saved public-bank answers.
CREATE FUNCTION console_learning_facts_v1() RETURNS TABLE(source_learner uuid,at timestamptz,last_at timestamptz,kind text,amount bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT a.learner_id,r.answered_at,r.answered_at,'answer',1::bigint FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
 UNION ALL SELECT learner_id,reviewed_at,reviewed_at,'review',1::bigint FROM review_logs
 UNION ALL SELECT learner_id,first_at,last_at,'public_bank',answers FROM public_bank_observation_days WHERE answers>0
$$;
REVOKE ALL ON FUNCTION console_learning_facts_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_learning_report_v1(p_from timestamptz,p_to timestamptz,p_include_internal boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()),
 events AS MATERIALIZED(SELECT i.canonical_id AS learner_id,e.at,e.last_at,e.kind,e.amount FROM console_learning_facts_v1() e JOIN ids i ON i.id=e.source_learner
 WHERE e.at<p_to AND (p_include_internal OR NOT EXISTS(SELECT 1 FROM excluded x WHERE x.id=e.source_learner))),
 firsts AS(SELECT learner_id,min(at) AS at FROM events GROUP BY learner_id),
 buckets AS(SELECT generate_series(date_trunc('day',p_from AT TIME ZONE 'Asia/Shanghai'),date_trunc('day',(p_to-interval '1 microsecond') AT TIME ZONE 'Asia/Shanghai'),interval '1 day') AS at)
 SELECT jsonb_build_object('learners',(SELECT count(DISTINCT learner_id) FROM events WHERE at>=p_from),
 'newLearners',(SELECT count(*) FROM firsts WHERE at>=p_from),
 'answers',(SELECT count(*) FROM events WHERE at>=p_from AND kind='answer'),
 'reviews',(SELECT count(*) FROM events WHERE at>=p_from AND kind='review'),
 'publicBankAnswers',CASE WHEN EXISTS(SELECT 1 FROM events WHERE kind='public_bank' AND ((at<p_from AND last_at>=p_from) OR (at>=p_from AND last_at>=p_to))) THEN NULL ELSE (SELECT coalesce(sum(amount),0) FROM events WHERE at>=p_from AND kind='public_bank') END,
 'publicBankObservedSince',(SELECT started_at FROM public_bank_observation_epoch LIMIT 1),
 'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'learners',(SELECT count(DISTINCT learner_id) FROM events e WHERE e.at>=p_from AND date_trunc('day',e.at AT TIME ZONE 'Asia/Shanghai')=b.at),'newLearners',(SELECT count(*) FROM firsts f WHERE f.at>=p_from AND date_trunc('day',f.at AT TIME ZONE 'Asia/Shanghai')=b.at)) ORDER BY b.at) FROM buckets b),
 'from',p_from,'asOf',p_to,'coverage','已保存作答、闪卡复习及已收到的公开题库本机作答观测；合并身份去重')
$$;

CREATE OR REPLACE FUNCTION admin_observation_retention_v1(p_from date,p_to date,p_as_of timestamptz,p_basis text,p_include_internal boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE today date:=(p_as_of AT TIME ZONE 'Asia/Shanghai')::date; result jsonb;
BEGIN
 IF p_from IS NULL OR p_to IS NULL OR p_as_of IS NULL OR NOT isfinite(p_as_of) OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<=p_from OR p_to-p_from>366 OR p_to>today+1 OR p_basis IS NULL OR p_basis NOT IN('first_recorded_learning_day','first_recorded_note_read_day') OR p_include_internal IS NULL THEN RAISE EXCEPTION 'invalid_retention_range';END IF;
 IF (SELECT count(*) FROM console_identities_v1())<>(SELECT count(*) FROM learners) THEN RAISE EXCEPTION 'retention_identity_cycle';END IF;
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()), events AS (
 SELECT source_learner AS learner_id,at FROM console_learning_facts_v1() WHERE p_basis='first_recorded_learning_day'
 UNION ALL SELECT learner_id,first_read_at FROM course_note_read_days WHERE p_basis='first_recorded_note_read_day'
 ), days AS (
 SELECT DISTINCT i.canonical_id AS learner_id,(e.at AT TIME ZONE 'Asia/Shanghai')::date AS day FROM events e JOIN ids i ON i.id=e.learner_id
 WHERE e.at<=p_as_of AND (p_include_internal OR NOT EXISTS(SELECT 1 FROM excluded x WHERE x.id=e.learner_id))
 ), firsts AS(SELECT learner_id,min(day) AS day FROM days GROUP BY learner_id),
 counts AS(SELECT c.day,w.offset_day,count(f.learner_id) AS learners,count(d.learner_id) AS retained FROM (SELECT p_from+n AS day FROM generate_series(0,p_to-p_from-1) n) c CROSS JOIN(VALUES(1),(7),(30)) w(offset_day) LEFT JOIN firsts f ON f.day=c.day LEFT JOIN days d ON d.learner_id=f.learner_id AND d.day=c.day+w.offset_day GROUP BY c.day,w.offset_day),
 cohorts AS(SELECT day,max(learners) AS learners,jsonb_agg(jsonb_build_object('day',offset_day,'state',CASE WHEN day+offset_day<today THEN 'observed' ELSE 'pending' END,'retained',CASE WHEN day+offset_day<today THEN retained ELSE NULL END,'rate',CASE WHEN day+offset_day<today AND learners>0 THEN retained::numeric/learners ELSE NULL END) ORDER BY offset_day) AS retention FROM counts GROUP BY day)
 SELECT jsonb_build_object('schemaVersion',1,'basis',p_basis,'timeZone','Asia/Shanghai','cohorts',jsonb_agg(jsonb_build_object('day',day,'learners',learners,'smallSample',learners<20,'retention',retention) ORDER BY day)) INTO result FROM cohorts;
 RETURN result;
END $$;

-- The legacy learning page keeps its additional fields but shares the same learning projection.
ALTER FUNCTION console_read_v1(text,integer,integer,text,text,uuid) RENAME TO console_read_before_unified_learning_v1;
CREATE FUNCTION console_read_v1(p_kind text,p_days integer,p_page integer,p_state text,p_type text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; since timestamptz; learning jsonb;
BEGIN
 result:=console_read_before_unified_learning_v1(p_kind,p_days,p_page,p_state,p_type,p_id);
 IF p_kind='learning' THEN
  since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
  learning:=console_learning_report_v1(since,now(),false);
  RETURN result||(learning-'trend'-'from'-'asOf'-'coverage');
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_before_unified_learning_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) TO %I',r.rolname);
 END LOOP;
END $$;

-- A source is a coarse, user-agent-reported visit observation, never a claim of nationality or registration origin.
CREATE TABLE learner_visit_source_events (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 visit_id uuid NOT NULL,
 channel text NOT NULL CHECK(channel IN('zhihu','tieba','baidu','wechat','weibo','xiaohongshu','bilibili','douyin','google','bing','campus_wall','other')),
 method text NOT NULL CHECK(method IN('utm','source','referrer')),
 observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(learner_id,visit_id)
);
CREATE INDEX learner_visit_source_events_recent ON learner_visit_source_events(learner_id,observed_at DESC);
ALTER TABLE learner_visit_source_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_visit_source_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON learner_visit_source_events FROM PUBLIC;

CREATE FUNCTION record_visit_source_v1(p_visit uuid,p_channel text,p_method text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id();
BEGIN
 IF who IS NULL OR p_visit IS NULL OR p_channel IS NULL OR p_channel NOT IN('zhihu','tieba','baidu','wechat','weibo','xiaohongshu','bilibili','douyin','google','bing','campus_wall','other') OR p_method IS NULL OR p_method NOT IN('utm','source','referrer') THEN RAISE EXCEPTION 'invalid_visit_source'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('visit-source:'||who::text,0));
 INSERT INTO learner_visit_source_events(learner_id,visit_id,channel,method) VALUES(who,p_visit,p_channel,p_method) ON CONFLICT DO NOTHING;
 -- Retain the first observation and the latest 99 per source identity.
 DELETE FROM learner_visit_source_events WHERE learner_id=who AND visit_id IN(
  SELECT visit_id FROM (SELECT visit_id,row_number() OVER(ORDER BY observed_at,visit_id) AS first_rank,row_number() OVER(ORDER BY observed_at DESC,visit_id DESC) AS recent_rank FROM learner_visit_source_events WHERE learner_id=who) ranked WHERE first_rank>1 AND recent_rank>99
 );
END $$;
CREATE FUNCTION console_visit_sources_v1() RETURNS TABLE(learner_id uuid,first_source jsonb,recent_source jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), sources AS MATERIALIZED(
  SELECT i.canonical_id,s.channel,s.method,s.observed_at,s.visit_id FROM learner_visit_source_events s JOIN ids i ON i.id=s.learner_id
  UNION ALL SELECT i.canonical_id,s.source,'legacy',s.recorded_at,NULL::uuid FROM learner_visit_sources s JOIN ids i ON i.id=s.learner_id WHERE s.source<>'direct_unknown'
 ), firsts AS (SELECT DISTINCT ON(canonical_id) canonical_id,jsonb_build_object('channel',channel,'method',method,'observedAt',observed_at) AS value FROM sources ORDER BY canonical_id,observed_at,visit_id),
 lasts AS (SELECT DISTINCT ON(canonical_id) canonical_id,jsonb_build_object('channel',channel,'method',method,'observedAt',observed_at) AS value FROM sources ORDER BY canonical_id,observed_at DESC,visit_id DESC)
 SELECT firsts.canonical_id,firsts.value,lasts.value FROM firsts JOIN lasts USING(canonical_id)
$$;
ALTER FUNCTION admin_presence_region_v1(text,integer,text,integer,text) RENAME TO admin_presence_before_visit_source_v1;
CREATE FUNCTION admin_presence_region_v1(p_state text,p_page integer,p_learner text,p_days integer,p_region text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 result:=admin_presence_before_visit_source_v1(p_state,p_page,p_learner,p_days,p_region);
 RETURN result||jsonb_build_object('items',coalesce((
  WITH sources AS MATERIALIZED(SELECT * FROM console_visit_sources_v1())
  SELECT jsonb_agg(item||jsonb_build_object('visitSource',jsonb_build_object('first',s.first_source,'recent',s.recent_source)) ORDER BY ordinal)
  FROM jsonb_array_elements(result->'items') WITH ORDINALITY t(item,ordinal)
  JOIN learner_observation_names n ON 'u'||n.number=item->>'ref'
  LEFT JOIN sources s ON s.learner_id=n.learner_id
 ),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION record_visit_source_v1(uuid,text,text),console_visit_sources_v1(),admin_presence_region_v1(text,integer,text,integer,text) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'record_activity_v3(uuid,text,boolean,boolean,bigint)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION record_visit_source_v1(uuid,text,text) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'admin_presence_before_visit_source_v1(text,integer,text,integer,text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION admin_presence_region_v1(text,integer,text,integer,text) TO %I',r.rolname);
 END LOOP;
END $$;

-- Compare both the bank observations and the deduplicated person count with raw rows.
ALTER FUNCTION console_accuracy_v1(integer) RENAME TO console_accuracy_before_unified_learning_v1;
CREATE FUNCTION console_accuracy_v1(p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE prior jsonb; learning jsonb; since timestamptz; checks jsonb; people bigint; bank_answers bigint;
BEGIN
 prior:=console_accuracy_before_unified_learning_v1(p_days);
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 learning:=console_learning_v2(since,now());
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()), facts AS (
  SELECT a.learner_id,r.answered_at AS at FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
  UNION ALL SELECT learner_id,reviewed_at FROM review_logs
  UNION ALL SELECT learner_id,first_at FROM public_bank_observation_days WHERE answers>0
 ) SELECT count(DISTINCT i.canonical_id) INTO people FROM facts f JOIN ids i ON i.id=f.learner_id WHERE f.at>=since AND f.at<now() AND NOT EXISTS(SELECT 1 FROM excluded x WHERE x.id=f.learner_id);
 SELECT coalesce(sum(d.answers),0) INTO bank_answers FROM public_bank_observation_days d WHERE d.first_at>=since AND d.last_at<now() AND NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=d.learner_id);
 checks:=(prior->'checks')||jsonb_build_array(
  jsonb_build_object('key','publicBankAnswers','label','题库本机作答观测','actual',bank_answers,'reported',learning->'publicBankAnswers','passed',bank_answers=(learning->>'publicBankAnswers')::bigint),
  jsonb_build_object('key','learners','label','作答或复习人数','actual',people,'reported',learning->'learners','passed',people=(learning->>'learners')::bigint));
 RETURN prior||jsonb_build_object('checks',checks,'passed',NOT EXISTS(SELECT 1 FROM jsonb_array_elements(checks) x WHERE (x->>'passed')::boolean IS NOT TRUE));
END $$;
REVOKE ALL ON FUNCTION console_accuracy_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_accuracy_before_unified_learning_v1(integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_accuracy_v1(integer) TO %I',r.rolname);
 END LOOP;
END $$;
