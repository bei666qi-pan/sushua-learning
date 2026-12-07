-- Content consumption is separate from the existing answer/review metric.
CREATE TABLE course_note_read_observations (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 note_id uuid NOT NULL REFERENCES course_artifacts(id) ON DELETE CASCADE,
 day date NOT NULL,
 first_read_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,note_id,day)
);
CREATE INDEX course_note_read_observations_time ON course_note_read_observations(first_read_at,learner_id);
CREATE INDEX course_note_read_observations_note ON course_note_read_observations(note_id);
CREATE INDEX course_note_read_observations_workspace ON course_note_read_observations(workspace_id);
ALTER TABLE course_note_read_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_note_read_observations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON course_note_read_observations FROM PUBLIC;

CREATE FUNCTION record_course_note_read_v2(p_note uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); workspace uuid:=app_current_workspace_id();
BEGIN
 IF who IS NULL OR workspace IS NULL OR NOT EXISTS(
  SELECT 1 FROM course_artifacts a JOIN workspaces w ON w.id=a.workspace_id
  WHERE a.id=p_note AND a.workspace_id=workspace AND a.learner_id=who
  AND a.kind='note' AND w.created_by_learner_id=who AND w.deleted_at IS NULL
  AND coalesce(a.body->>'noteRole','')<>'organization-preview'
  AND coalesce(a.body->>'noteLayout','')<>'chapters-v1'
 ) THEN RAISE EXCEPTION 'note_read_not_found'; END IF;
 INSERT INTO course_note_read_observations(learner_id,workspace_id,note_id,day)
 VALUES(who,workspace,p_note,(now() AT TIME ZONE 'Asia/Shanghai')::date)
 ON CONFLICT(learner_id,note_id,day) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION record_course_note_read_v2(uuid) FROM PUBLIC;

-- Canonical identity and exclusion resolution happen once for all event sources.
CREATE FUNCTION console_engagement_days_v1(p_as_of timestamptz,p_include_internal boolean DEFAULT false)
RETURNS TABLE(learner_id uuid,day date,first_at timestamptz,last_at timestamptz,read_note boolean,practice boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()),
 excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()),
 facts AS(
  SELECT source_learner AS learner_id,at,false AS read_note FROM console_learning_facts_v1()
  UNION ALL SELECT learner_id,first_read_at,true FROM course_note_read_days
  UNION ALL SELECT learner_id,first_read_at,true FROM course_note_read_observations
 )
 SELECT i.canonical_id,(f.at AT TIME ZONE 'Asia/Shanghai')::date,min(f.at),max(f.at),bool_or(f.read_note),bool_or(NOT f.read_note)
 FROM facts f JOIN ids i ON i.id=f.learner_id
 WHERE f.at<p_as_of AND (p_include_internal OR NOT EXISTS(SELECT 1 FROM excluded x WHERE x.id=f.learner_id))
 GROUP BY i.canonical_id,(f.at AT TIME ZONE 'Asia/Shanghai')::date
$$;
REVOKE ALL ON FUNCTION console_engagement_days_v1(timestamptz,boolean) FROM PUBLIC;

CREATE FUNCTION console_engagement_v1(p_from timestamptz,p_to timestamptz,p_previous_from timestamptz,p_previous_to timestamptz,p_include_internal boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE today date:=(p_to AT TIME ZONE 'Asia/Shanghai')::date; result jsonb;
BEGIN
 IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<=p_from OR p_to-p_from>interval '90 days'
 OR p_previous_from IS NULL OR p_previous_to IS NULL OR p_previous_to<=p_previous_from OR p_previous_to>p_from OR p_include_internal IS NULL
 THEN RAISE EXCEPTION 'invalid_engagement_range'; END IF;
 IF (SELECT count(*) FROM console_identities_v1())<>(SELECT count(*) FROM learners) THEN RAISE EXCEPTION 'retention_identity_cycle'; END IF;
 WITH days AS MATERIALIZED(SELECT * FROM console_engagement_days_v1(p_to,p_include_internal)),
 firsts AS MATERIALIZED(SELECT learner_id,min(first_at) AS first_at,min(day) AS first_day FROM days GROUP BY learner_id),
 current_people AS MATERIALIZED(
  SELECT d.learner_id,f.first_at,bool_or(d.read_note) AS read_note,bool_or(d.practice) AS practice
  FROM days d JOIN firsts f USING(learner_id) WHERE d.first_at>=p_from GROUP BY d.learner_id,f.first_at
 ), previous_people AS(
  SELECT DISTINCT d.learner_id,f.first_at FROM days d JOIN firsts f USING(learner_id)
  WHERE d.first_at>=p_previous_from AND d.first_at<p_previous_to
 ), buckets AS(
  SELECT d::date AS day FROM generate_series((p_from AT TIME ZONE 'Asia/Shanghai')::date::timestamp,today::timestamp,interval '1 day') d
 ), windows AS(
  SELECT n,day::date AS day FROM (VALUES(1),(7),(30)) w(n)
  CROSS JOIN LATERAL generate_series((today-n-30)::timestamp,(today-n-1)::timestamp,interval '1 day') day
 ), retention_counts AS MATERIALIZED(
  SELECT w.n,w.day,count(f.learner_id) AS eligible,count(r.learner_id) AS retained
  FROM windows w LEFT JOIN firsts f ON f.first_day=w.day
  LEFT JOIN days r ON r.learner_id=f.learner_id AND r.day=w.day+w.n GROUP BY w.n,w.day
 ), retention_summary AS(
  SELECT n,min(day) AS from_day,max(day) AS to_day,sum(eligible) AS eligible,sum(retained) AS retained
  FROM retention_counts GROUP BY n
 ), cohort_counts AS(
  SELECT f.first_day AS day,n,count(*) AS eligible,count(r.learner_id) AS retained
  FROM firsts f CROSS JOIN (VALUES(1),(7),(30)) w(n)
  LEFT JOIN days r ON r.learner_id=f.learner_id AND r.day=f.first_day+n
  WHERE f.first_day>=today-60 GROUP BY f.first_day,n
 ), cohorts AS(
  SELECT day,max(eligible) AS learners,jsonb_agg(jsonb_build_object('day',n,
   'state',CASE WHEN day+n<today THEN 'observed' ELSE 'pending' END,
   'retained',CASE WHEN day+n<today THEN retained ELSE NULL END,
   'rate',CASE WHEN day+n<today THEN retained::numeric/nullif(eligible,0) ELSE NULL END) ORDER BY n) AS retention
  FROM cohort_counts GROUP BY day
 ), sources AS MATERIALIZED(SELECT * FROM console_visit_sources_v1()), source_counts AS(
  SELECT CASE WHEN (s.first_source->>'observedAt')::timestamptz<=p.first_at THEN s.first_source->>'channel' ELSE 'unknown' END AS channel,count(*) AS learners
  FROM current_people p LEFT JOIN sources s ON s.learner_id=p.learner_id WHERE p.first_at>=p_from GROUP BY 1
 )
 SELECT jsonb_build_object(
  'summary',(SELECT jsonb_build_object('learners',count(*),'newLearners',count(*) FILTER(WHERE first_at>=p_from),
   'returningLearners',count(*) FILTER(WHERE first_at<p_from),'readers',count(*) FILTER(WHERE read_note),'practitioners',count(*) FILTER(WHERE practice)) FROM current_people),
  'previous',(SELECT jsonb_build_object('learners',count(*),'newLearners',count(*) FILTER(WHERE first_at>=p_previous_from),'returningLearners',count(*) FILTER(WHERE first_at<p_previous_from)) FROM previous_people),
  'trend',(SELECT coalesce(jsonb_agg(point ORDER BY day),'[]'::jsonb) FROM (
   SELECT b.day,jsonb_build_object('at',b.day,'learners',count(d.learner_id),'newLearners',count(d.learner_id) FILTER(WHERE f.first_day=b.day),
   'returningLearners',count(d.learner_id) FILTER(WHERE f.first_day<b.day)) AS point
   FROM buckets b LEFT JOIN days d ON d.day=b.day AND d.first_at>=p_from LEFT JOIN firsts f ON f.learner_id=d.learner_id GROUP BY b.day) t),
  'retention',jsonb_build_object(
   'summary',(SELECT jsonb_agg(jsonb_build_object('day',n,'from',from_day,'to',to_day,'eligible',eligible,'retained',retained,
    'rate',retained::numeric/nullif(eligible,0),'smallSample',eligible>0 AND eligible<20) ORDER BY n) FROM retention_summary),
   'cohorts',(SELECT coalesce(jsonb_agg(jsonb_build_object('day',day,'learners',learners,'smallSample',learners<20,'retention',retention) ORDER BY day DESC),'[]'::jsonb) FROM cohorts)),
  'sources',(SELECT coalesce(jsonb_agg(jsonb_build_object('channel',coalesce(channel,'unknown'),'learners',learners) ORDER BY learners DESC,channel),'[]'::jsonb) FROM source_counts),
  'coverage',jsonb_build_object('basis','first_recorded_content_use','noteReadSeconds',1,
   'publicBankObservedSince',(SELECT started_at FROM public_bank_observation_epoch LIMIT 1),
   'firstNoteReadAt',(SELECT min(at) FROM (SELECT first_read_at AS at FROM course_note_read_days UNION ALL SELECT first_read_at FROM course_note_read_observations) n),
   'firstSourceAt',(SELECT min(observed_at) FROM learner_visit_source_events)),
  'from',p_from,'asOf',p_to,'includeInternal',p_include_internal) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_engagement_v1(timestamptz,timestamptz,timestamptz,timestamptz,boolean) FROM PUBLIC;

CREATE FUNCTION console_engagement_people_v1(p_days integer,p_metric text,p_retention_day integer,p_as_of timestamptz,p_page integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE today date:=(p_as_of AT TIME ZONE 'Asia/Shanghai')::date; since timestamptz; result jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) OR p_metric IS NULL OR p_metric NOT IN('learning','new','returning','readers','practice','retained','eligible')
 OR p_retention_day IS NULL OR p_retention_day NOT IN(1,7,30) OR p_as_of IS NULL OR NOT isfinite(p_as_of) OR p_as_of>now()
 OR p_as_of<now()-interval '366 days' OR p_page IS NULL OR p_page<1 OR p_page>5000 THEN RAISE EXCEPTION 'invalid_engagement_people'; END IF;
 since:=((today-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 WITH days AS MATERIALIZED(SELECT * FROM console_engagement_days_v1(p_as_of,false)), firsts AS MATERIALIZED(
  SELECT learner_id,min(first_at) AS first_at,min(day) AS first_day,max(last_at) AS last_at FROM days GROUP BY learner_id
 ), active AS(
  SELECT learner_id,bool_or(read_note) AS read_note,bool_or(practice) AS practice FROM days WHERE first_at>=since GROUP BY learner_id
 ), selected AS MATERIALIZED(
  SELECT f.* FROM firsts f LEFT JOIN active a USING(learner_id)
  WHERE CASE p_metric
   WHEN 'learning' THEN a.learner_id IS NOT NULL
   WHEN 'new' THEN a.learner_id IS NOT NULL AND f.first_at>=since
   WHEN 'returning' THEN a.learner_id IS NOT NULL AND f.first_at<since
   WHEN 'readers' THEN a.read_note
   WHEN 'practice' THEN a.practice
   WHEN 'eligible' THEN f.first_day BETWEEN today-p_retention_day-30 AND today-p_retention_day-1
   WHEN 'retained' THEN f.first_day BETWEEN today-p_retention_day-30 AND today-p_retention_day-1
    AND EXISTS(SELECT 1 FROM days d WHERE d.learner_id=f.learner_id AND d.day=f.first_day+p_retention_day)
  END
 ), page AS(SELECT * FROM selected ORDER BY last_at DESC,learner_id LIMIT 25 OFFSET (p_page-1)*25),
 names AS MATERIALIZED(SELECT * FROM console_guest_names_v1())
 SELECT jsonb_build_object('total',(SELECT count(*) FROM selected),'page',p_page,'pageSize',25,'asOf',p_as_of,
  'items',coalesce(jsonb_agg(jsonb_build_object('ref','u'||n.number,'name',CASE WHEN l.user_id IS NULL THEN coalesce(g.name,'游客') ELSE coalesce(nullif(u.name,''),'账号') END,
   'kind',CASE WHEN l.user_id IS NULL THEN 'guest' ELSE 'registered' END,'firstLearningAt',p.first_at,'lastLearningAt',p.last_at) ORDER BY p.last_at DESC,p.learner_id),'[]'::jsonb)) INTO result
 FROM page p JOIN learners l ON l.id=p.learner_id JOIN learner_observation_names n ON n.learner_id=p.learner_id
 LEFT JOIN users u ON u.id=l.user_id LEFT JOIN names g ON g.learner_id=p.learner_id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_engagement_people_v1(integer,text,integer,timestamptz,integer) FROM PUBLIC;

ALTER FUNCTION console_accuracy_v1(integer) RENAME TO console_accuracy_before_engagement_v1;
CREATE FUNCTION console_accuracy_v1(p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE prior jsonb; report jsonb; since timestamptz; checks jsonb; actual record;
BEGIN
 prior:=console_accuracy_before_engagement_v1(p_days);
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 report:=console_engagement_v1(since,now(),since-p_days*interval '1 day',now()-p_days*interval '1 day',false);
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()), facts AS(
  SELECT source_learner AS learner_id,at,false AS read_note FROM console_learning_facts_v1()
  UNION ALL SELECT learner_id,first_read_at,true FROM course_note_read_days
  UNION ALL SELECT learner_id,first_read_at,true FROM course_note_read_observations
 ), people AS(
  SELECT i.canonical_id,min(f.at) AS first_at,bool_or(f.at>=since) AS active,bool_or(f.at>=since AND f.read_note) AS read_note
  FROM facts f JOIN ids i ON i.id=f.learner_id WHERE f.at<now() AND NOT EXISTS(SELECT 1 FROM excluded x WHERE x.id=f.learner_id) GROUP BY i.canonical_id
 )
 SELECT count(*) FILTER(WHERE active) AS learners,count(*) FILTER(WHERE active AND first_at>=since) AS new_learners,
 count(*) FILTER(WHERE active AND first_at<since) AS returning,count(*) FILTER(WHERE read_note) AS readers INTO actual FROM people;
 SELECT jsonb_agg(jsonb_build_object('key',key,'label',label,'actual',raw,'reported',shown,'passed',raw=shown)) INTO checks
 FROM (VALUES
  ('contentLearners','学习用户',actual.learners,(report#>>'{summary,learners}')::bigint),
  ('newContentLearners','新增学习用户',actual.new_learners,(report#>>'{summary,newLearners}')::bigint),
  ('returningContentLearners','回访学习用户',actual.returning,(report#>>'{summary,returningLearners}')::bigint),
  ('noteReaders','笔记阅读用户',actual.readers,(report#>>'{summary,readers}')::bigint)
 ) v(key,label,raw,shown);
 checks:=coalesce(prior->'checks','[]'::jsonb)||checks;
 RETURN prior||jsonb_build_object('checks',checks,'passed',NOT EXISTS(SELECT 1 FROM jsonb_array_elements(checks) c WHERE (c->>'passed')::boolean IS NOT TRUE));
END $$;
REVOKE ALL ON FUNCTION console_accuracy_v1(integer) FROM PUBLIC;

-- Derive privileges from existing boundaries for both production and local roles.
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'record_note_read_v1(uuid,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION record_course_note_read_v2(uuid) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_engagement_v1(timestamptz,timestamptz,timestamptz,timestamptz,boolean),console_engagement_people_v1(integer,text,integer,timestamptz,integer),console_accuracy_v1(integer) TO %I',r.rolname);
 END LOOP;
END $$;
