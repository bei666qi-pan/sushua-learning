-- Account observation stays in PostgreSQL, independent from anonymous traffic analytics.
CREATE TABLE learner_observation_names (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 number bigint GENERATED ALWAYS AS IDENTITY UNIQUE
);
ALTER TABLE learner_observation_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_observation_names FORCE ROW LEVEL SECURITY;
REVOKE ALL ON learner_observation_names FROM PUBLIC;
INSERT INTO learner_observation_names(learner_id) SELECT id FROM learners ORDER BY created_at,id;
CREATE FUNCTION assign_observation_name_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN INSERT INTO learner_observation_names(learner_id) VALUES(NEW.id); RETURN NEW; END $$;
REVOKE ALL ON FUNCTION assign_observation_name_v1() FROM PUBLIC;
CREATE TRIGGER learner_observation_name AFTER INSERT ON learners FOR EACH ROW EXECUTE FUNCTION assign_observation_name_v1();

CREATE FUNCTION console_identities_v1() RETURNS TABLE(id uuid,canonical_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH RECURSIVE identities(id,canonical_id) AS (
 SELECT id,id FROM learners WHERE merged_into_id IS NULL
 UNION ALL SELECT l.id,i.canonical_id FROM learners l JOIN identities i ON l.merged_into_id=i.id
 ) SELECT * FROM identities
$$;
REVOKE ALL ON FUNCTION console_identities_v1() FROM PUBLIC;
CREATE INDEX learners_merged_into_observation ON learners(merged_into_id) WHERE merged_into_id IS NOT NULL;
CREATE TABLE learner_presence_tabs (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 tab_id uuid NOT NULL, path text NOT NULL, visible boolean NOT NULL, active boolean NOT NULL,
 seen_at timestamptz NOT NULL, PRIMARY KEY(learner_id,tab_id)
);
CREATE INDEX learner_presence_tabs_seen ON learner_presence_tabs(seen_at);
CREATE TABLE learner_page_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 path text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX learner_page_events_time ON learner_page_events(learner_id,occurred_at DESC,id DESC);
ALTER TABLE learner_presence_tabs ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_presence_tabs FORCE ROW LEVEL SECURITY;
ALTER TABLE learner_page_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_page_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON learner_presence_tabs,learner_page_events FROM PUBLIC;
ALTER TABLE learner_presence ADD COLUMN measured_at timestamptz, ADD COLUMN measured_active boolean NOT NULL DEFAULT false;

CREATE FUNCTION record_activity_v2(p_tab uuid,p_path text,p_visible boolean,p_active boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); canonical uuid; at timestamptz; last_at timestamptz; was_active boolean; members uuid[];
 old_path text; old_visible boolean; old_seen timestamptz; seconds numeric:=0; start_today timestamptz; is_active boolean;
BEGIN
 IF who IS NULL OR NOT EXISTS(SELECT 1 FROM learners WHERE id=who) THEN RAISE EXCEPTION 'activity_identity_required'; END IF;
 IF p_tab IS NULL OR p_path IS NULL OR p_visible IS NULL OR p_active IS NULL
 OR p_path !~ '^/((home|classroom|courses|upload|explore|b|reviews|wrong-questions|workspace|workspaces|study|practice|library|learn|bank|quiz|flashcards|account|login|feedback)(/:id)?)?$'
 THEN RAISE EXCEPTION 'invalid_activity'; END IF;
 WITH RECURSIVE lineage AS(SELECT id,merged_into_id,0 AS depth FROM learners WHERE id=who
 UNION ALL SELECT l.id,l.merged_into_id,p.depth+1 FROM learners l JOIN lineage p ON l.id=p.merged_into_id WHERE p.depth<100)
 SELECT id INTO canonical FROM lineage WHERE merged_into_id IS NULL;
 WITH RECURSIVE family AS(SELECT canonical AS id UNION ALL SELECT l.id FROM learners l JOIN family f ON l.merged_into_id=f.id)
 SELECT array_agg(id) INTO members FROM family;
 IF canonical IS NULL THEN RAISE EXCEPTION 'activity_identity_cycle'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('activity:'||canonical::text,0));
 at:=clock_timestamp();
 SELECT path,visible,seen_at INTO old_path,old_visible,old_seen FROM learner_presence_tabs WHERE learner_id=who AND tab_id=p_tab;
 -- Stale tabs are removed per identity; the roster only treats fresh visible tabs as online.
 DELETE FROM learner_presence_tabs WHERE learner_id=who AND seen_at<at-interval '1 day';
 IF (SELECT count(*) FROM learner_presence_tabs WHERE learner_id=who)>=50 AND old_seen IS NULL THEN RETURN; END IF;
 INSERT INTO learner_presence_tabs VALUES(who,p_tab,p_path,p_visible,p_visible AND p_active,at)
 ON CONFLICT(learner_id,tab_id) DO UPDATE SET path=EXCLUDED.path,visible=EXCLUDED.visible,active=EXCLUDED.active,seen_at=EXCLUDED.seen_at;
 SELECT EXISTS(SELECT 1 FROM learner_presence_tabs t
 WHERE t.learner_id=ANY(members) AND t.visible AND t.active AND t.seen_at>=at-interval '45 seconds') INTO is_active;
 SELECT measured_at,measured_active INTO last_at,was_active FROM learner_presence WHERE learner_id=canonical;
 IF was_active AND last_at>=at-interval '45 seconds' AND at>last_at THEN seconds:=extract(epoch FROM at-last_at); END IF;
 INSERT INTO learner_presence(learner_id,last_seen_at,measured_at,measured_active) VALUES(canonical,at,at,is_active)
 ON CONFLICT(learner_id) DO UPDATE SET last_seen_at=EXCLUDED.last_seen_at,measured_at=EXCLUDED.measured_at,measured_active=EXCLUDED.measured_active;
 start_today:=date_trunc('day',at AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai';
 IF seconds>0 AND last_at<start_today THEN
 INSERT INTO learner_activity_days VALUES(canonical,(last_at AT TIME ZONE 'Asia/Shanghai')::date,extract(epoch FROM start_today-last_at))
 ON CONFLICT(learner_id,day) DO UPDATE SET active_seconds=learner_activity_days.active_seconds+EXCLUDED.active_seconds;
 seconds:=extract(epoch FROM at-start_today);
 END IF;
 IF seconds>0 THEN
 INSERT INTO learner_activity_days VALUES(canonical,(at AT TIME ZONE 'Asia/Shanghai')::date,seconds)
 ON CONFLICT(learner_id,day) DO UPDATE SET active_seconds=learner_activity_days.active_seconds+EXCLUDED.active_seconds;
 END IF;
 IF p_visible AND (old_path IS DISTINCT FROM p_path OR NOT coalesce(old_visible,false) OR old_seen<at-interval '30 minutes') THEN
 INSERT INTO learner_page_events(learner_id,path,occurred_at) VALUES(who,p_path,at);
 END IF;
 -- Bound the lightweight navigation history, never delete business facts.
 DELETE FROM learner_page_events WHERE learner_id=who AND id IN(
 SELECT id FROM learner_page_events WHERE learner_id=who ORDER BY occurred_at DESC,id DESC OFFSET 1000);
END $$;
REVOKE ALL ON FUNCTION record_activity_v2(uuid,text,boolean,boolean) FROM PUBLIC;

CREATE FUNCTION console_presence_people_v1() RETURNS TABLE(learner_id uuid,ref text,name text,kind text,online boolean,active boolean,last_seen_at timestamptz,path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH identities AS MATERIALIZED(SELECT * FROM console_identities_v1()), pulses AS (
 SELECT i.canonical_id,max(p.last_seen_at) AS last_seen FROM learner_presence p JOIN identities i ON i.id=p.learner_id GROUP BY i.canonical_id
 ), tabs AS (
 SELECT i.canonical_id,bool_or(t.visible AND t.seen_at BETWEEN now()-interval '45 seconds' AND now()) AS online,
 bool_or(t.visible AND t.active AND t.seen_at BETWEEN now()-interval '45 seconds' AND now()) AS active
 FROM learner_presence_tabs t JOIN identities i ON i.id=t.learner_id GROUP BY i.canonical_id
 )
 SELECT l.id,'u'||n.number,CASE WHEN l.user_id IS NULL THEN '游客'||n.number ELSE coalesce(nullif(u.name,''),'账号'||n.number) END,
 CASE WHEN l.user_id IS NULL THEN 'guest' ELSE 'registered' END,
 coalesce(t.online,p.last_seen BETWEEN now()-interval '45 seconds' AND now(),false),coalesce(t.active,false),p.last_seen,
 (SELECT x.path FROM learner_presence_tabs x JOIN identities i ON i.id=x.learner_id WHERE i.canonical_id=l.id ORDER BY (x.visible AND x.seen_at>=now()-interval '45 seconds') DESC,x.seen_at DESC,x.tab_id LIMIT 1)
 FROM learners l JOIN learner_observation_names n ON n.learner_id=l.id LEFT JOIN users u ON u.id=l.user_id
 LEFT JOIN pulses p ON p.canonical_id=l.id LEFT JOIN tabs t ON t.canonical_id=l.id WHERE l.merged_into_id IS NULL
$$;
REVOKE ALL ON FUNCTION console_presence_people_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION admin_user_usage_v1(p_learner uuid,p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 RETURN (WITH ids AS MATERIALIZED(SELECT id FROM console_identities_v1() WHERE canonical_id=p_learner)
 SELECT jsonb_build_object(
 'aiCalls',(SELECT count(*) FROM ai_budget_reservations WHERE learner_id IN(SELECT id FROM ids) AND state='settled' AND created_at>=since AND created_at<=now()),
 'parsedDocuments',(SELECT count(DISTINCT resource_id) FROM jobs WHERE learner_id IN(SELECT id FROM ids) AND type='document.parse' AND state IN('succeeded','partially_succeeded') AND requested_at>=since AND requested_at<=now()),
 'answers',(SELECT count(*) FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id IN(SELECT id FROM ids) AND r.answered_at>=since AND r.answered_at<=now()),
 'reviews',(SELECT count(*) FROM review_logs WHERE learner_id IN(SELECT id FROM ids) AND reviewed_at>=since AND reviewed_at<=now()),
 'answerSeconds',(SELECT sum(r.duration_ms)::numeric/1000 FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id IN(SELECT id FROM ids) AND r.answered_at>=since AND r.answered_at<=now()),
 'source',(SELECT source FROM learner_visit_sources WHERE learner_id IN(SELECT id FROM ids) ORDER BY recorded_at LIMIT 1),
 'days',p_days,'durationBasis','submitted_answer_elapsed','aiBasis','settled_provider_calls'));
END $$;

CREATE OR REPLACE FUNCTION admin_presence_v1(p_state text,p_page integer,p_learner text,p_days integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since date; result jsonb; who uuid;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) OR p_page IS NULL OR p_page NOT BETWEEN 1 AND 5000
 OR p_state IS NULL OR p_state NOT IN('','online','recent','all','offline','lookup') THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 since:=(now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1);
 IF p_state='' THEN p_state:='online'; END IF;
 IF p_state='lookup' THEN
 SELECT canonical_id INTO who FROM console_identities_v1() WHERE id::text=p_learner;
 IF who IS NULL THEN SELECT learner_id INTO who FROM console_presence_people_v1() WHERE ref=p_learner OR name=p_learner ORDER BY learner_id LIMIT 1; END IF;
 END IF;
 WITH people AS MATERIALIZED(SELECT * FROM console_presence_people_v1()), filtered AS(
 SELECT * FROM people WHERE CASE p_state WHEN 'lookup' THEN learner_id=who WHEN 'online' THEN online WHEN 'offline' THEN NOT online
 WHEN 'recent' THEN last_seen_at>=now()-interval '24 hours' ELSE true END
 ), page AS(SELECT * FROM filtered ORDER BY online DESC,last_seen_at DESC NULLS LAST,learner_id LIMIT 20 OFFSET (p_page-1)*20)
 SELECT jsonb_build_object('asOf',now(),'state',p_state,'timeZone','Asia/Shanghai','days',p_days,'page',p_page,'pageSize',20,
 'onlineWindowSeconds',45,'basis','visible_heartbeat','found',CASE WHEN p_state='lookup' THEN who IS NOT NULL END,
 'online',(SELECT count(*) FROM people WHERE online),'recent',(SELECT count(*) FROM people WHERE last_seen_at>=now()-interval '24 hours'),
 'total',(SELECT count(*) FROM filtered),'hasMore',(SELECT count(*) FROM filtered)>p_page*20,
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('ref',p.ref,'name',p.name,'kind',p.kind,'online',p.online,'active',p.active,
 'lastSeenAt',p.last_seen_at,'path',p.path,
 'activeSecondsToday',(SELECT coalesce(sum(a.active_seconds),0) FROM learner_activity_days a JOIN console_identities_v1() i ON i.id=a.learner_id WHERE i.canonical_id=p.learner_id AND a.day=(now() AT TIME ZONE 'Asia/Shanghai')::date),
 'activeSecondsRange',(SELECT coalesce(sum(a.active_seconds),0) FROM learner_activity_days a JOIN console_identities_v1() i ON i.id=a.learner_id WHERE i.canonical_id=p.learner_id AND a.day BETWEEN since AND (now() AT TIME ZONE 'Asia/Shanghai')::date),
 'usage',admin_user_usage_v1(p.learner_id,p_days)) ORDER BY p.online DESC,p.last_seen_at DESC NULLS LAST,p.learner_id) FROM page p),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;

CREATE FUNCTION console_user_activity_v1(p_ref text,p_days integer,p_page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid; since timestamptz;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) OR p_page IS NULL OR p_page NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'invalid_activity_range'; END IF;
 SELECT learner_id INTO who FROM console_presence_people_v1() WHERE ref=p_ref;
 IF who IS NULL THEN RAISE EXCEPTION 'activity_not_found'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 RETURN (WITH ids AS MATERIALIZED(SELECT id FROM console_identities_v1() WHERE canonical_id=who), events AS(
 SELECT 'page:'||id AS id,'pageview'::text AS action,path,occurred_at AS at,'observed'::text AS basis,NULL::text AS state FROM learner_page_events WHERE learner_id IN(SELECT id FROM ids) AND occurred_at>=since AND occurred_at<=now()
 UNION ALL SELECT 'answer:'||r.id,'answer_saved',NULL,r.answered_at,'saved',NULL FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id IN(SELECT id FROM ids) AND r.answered_at>=since AND r.answered_at<=now()
 UNION ALL SELECT 'review:'||id,'review_saved',NULL,reviewed_at,'saved',NULL FROM review_logs WHERE learner_id IN(SELECT id FROM ids) AND reviewed_at>=since AND reviewed_at<=now()
 UNION ALL SELECT 'course:'||id,'course_'||kind,NULL,created_at,'saved',state FROM course_jobs WHERE learner_id IN(SELECT id FROM ids) AND created_at>=since AND created_at<=now()
 UNION ALL SELECT 'prepare:'||id,'learning_requested',NULL,created_at,'saved',state FROM learning_preparations WHERE learner_id IN(SELECT id FROM ids) AND created_at>=since AND created_at<=now()
 UNION ALL SELECT 'upload:'||d.id,'upload_saved',NULL,d.created_at,'saved',d.parse_status::text FROM documents d WHERE EXISTS(SELECT 1 FROM jobs j JOIN source_assets a ON a.id=j.resource_id JOIN document_versions v ON v.id=a.document_version_id WHERE v.document_id=d.id AND j.type='file.scan' AND j.learner_id IN(SELECT id FROM ids)) AND d.created_at>=since AND d.created_at<=now()
 ), page AS(SELECT * FROM events ORDER BY at DESC,id DESC LIMIT 50 OFFSET (p_page-1)*50)
 SELECT jsonb_build_object('asOf',now(),'from',since,'days',p_days,'page',p_page,'pageSize',50,'total',(SELECT count(*) FROM events),
 'hasMore',(SELECT count(*) FROM events)>p_page*50,'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'action',action,'path',path,'at',at,'basis',basis,'state',state) ORDER BY at DESC,id DESC) FROM page),'[]'::jsonb)));
END $$;
REVOKE ALL ON FUNCTION console_user_activity_v1(text,integer,integer) FROM PUBLIC;

DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('record_activity_v1()'::regprocedure);
 definition:=replace(definition,'INSERT INTO learner_presence VALUES(who,at)','INSERT INTO learner_presence(learner_id,last_seen_at) VALUES(who,at)');EXECUTE definition;
END $$;

-- Every online surface uses canonical people. Stay aggregates also merge claimed guests.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('admin_learning_stay_v1(integer)'::regprocedure);
 definition:=replace(definition,'FROM learner_presence WHERE last_seen_at >= as_of - interval ''45 seconds''','FROM console_presence_people_v1() WHERE online');
 definition:=replace(definition,'SELECT learner_id, sum(active_seconds) AS seconds FROM learner_activity_days', 'SELECT i.canonical_id AS learner_id, sum(active_seconds) AS seconds FROM learner_activity_days a JOIN identities i ON i.id=a.learner_id');
 definition:=replace(definition,'WHERE day BETWEEN since AND today GROUP BY learner_id','WHERE day BETWEEN since AND today GROUP BY i.canonical_id');
 definition:=replace(definition,'count(*) FROM learner_activity_days a WHERE a.day = d.day','count(DISTINCT i.canonical_id) FROM learner_activity_days a JOIN identities i ON i.id=a.learner_id WHERE a.day = d.day');
 -- Returned-stay joins must include the guest history and average by person, not source identity.
 definition:=replace(definition,'JOIN learner_activity_days a ON a.learner_id = f.learner_id', 'JOIN (SELECT i.canonical_id AS learner_id,a.day,sum(a.active_seconds) AS active_seconds FROM learner_activity_days a JOIN identities i ON i.id=a.learner_id GROUP BY i.canonical_id,a.day) a ON a.learner_id = f.learner_id');
 definition:=replace(definition,'avg(a.active_seconds) FROM learner_activity_days a WHERE a.day = d.day','avg(s.seconds) FROM (SELECT sum(a.active_seconds) AS seconds FROM learner_activity_days a JOIN identities i ON i.id=a.learner_id WHERE a.day=d.day GROUP BY i.canonical_id) s');
 EXECUTE definition;
 definition:=pg_get_functiondef('console_attention_v2()'::regprocedure);
 definition:=replace(definition,'FROM learner_presence WHERE last_seen_at>=now()-interval ''45 seconds''','FROM console_presence_people_v1() WHERE online');EXECUTE definition;
 definition:=pg_get_functiondef('admin_operations_v1(integer)'::regprocedure);
 definition:=replace(definition,'FROM learner_presence WHERE last_seen_at>=at-interval ''45 seconds''','FROM console_presence_people_v1() WHERE online');EXECUTE definition;
 definition:=pg_get_functiondef('console_read_v1(text,integer,integer,text,text,uuid)'::regprocedure);
 definition:=replace(definition,'admin_presence_v1(p_state, p_page, p_type, least(p_days, 30))','admin_presence_v1(p_state, p_page, p_type, p_days)');EXECUTE definition;
END $$;

CREATE FUNCTION console_accuracy_v1(p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz; learning jsonb; checks jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) THEN RAISE EXCEPTION 'invalid_accuracy_range'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 learning:=console_learning_v2(since,now());
 WITH expected AS(
 SELECT 'answers' AS key,'已保存作答' AS label,count(*) AS actual,(learning->>'answers')::bigint AS reported FROM responses WHERE answered_at>=since AND answered_at<now()
 UNION ALL SELECT 'reviews','已保存复习',count(*),(learning->>'reviews')::bigint FROM review_logs WHERE reviewed_at>=since AND reviewed_at<now()
 UNION ALL SELECT 'identities','身份覆盖',(SELECT count(*) FROM learners),count(*) FROM console_identities_v1()
 UNION ALL SELECT 'online','在线人数',count(*),(console_attention_v2()->>'online')::bigint FROM console_presence_people_v1() WHERE online
 ) SELECT jsonb_agg(jsonb_build_object('key',key,'label',label,'actual',actual,'reported',reported,'passed',actual=reported)) INTO checks FROM expected;
 RETURN jsonb_build_object('asOf',now(),'from',since,'days',p_days,'checks',checks,'passed',NOT EXISTS(SELECT 1 FROM jsonb_array_elements(checks) x WHERE (x->>'passed')::boolean IS NOT TRUE));
END $$;
REVOKE ALL ON FUNCTION console_accuracy_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'learner_presence','INSERT') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION record_activity_v2(uuid,text,boolean,boolean) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION console_user_activity_v1(text,integer,integer),console_accuracy_v1(integer) TO %I',r.rolname);
 END LOOP;
END $$;
