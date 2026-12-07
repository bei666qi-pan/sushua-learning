-- Learning observation uses saved facts, independent from anonymous traffic.
CREATE TABLE learner_observation_labels (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 internal boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE observation_label_operations (
 key uuid PRIMARY KEY, learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 version integer NOT NULL, internal boolean NOT NULL, reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 actor text NOT NULL DEFAULT session_user, created_at timestamptz NOT NULL DEFAULT now(), result jsonb NOT NULL
);
CREATE TABLE course_note_read_days (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 session_id uuid NOT NULL REFERENCES course_sessions(id) ON DELETE CASCADE,
 day date NOT NULL, first_read_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,session_id,day)
);
ALTER TABLE learner_observation_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_observation_labels FORCE ROW LEVEL SECURITY;
ALTER TABLE observation_label_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE observation_label_operations FORCE ROW LEVEL SECURITY;
ALTER TABLE course_note_read_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_note_read_days FORCE ROW LEVEL SECURITY;
REVOKE ALL ON learner_observation_labels,observation_label_operations,course_note_read_days FROM PUBLIC;

CREATE FUNCTION console_excluded_identities_v1() RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1())
 SELECT i.id FROM ids i WHERE EXISTS(SELECT 1 FROM ids m JOIN learner_observation_labels l ON l.learner_id=m.id AND l.internal WHERE m.canonical_id=i.canonical_id)
$$;
CREATE FUNCTION console_observation_label_v1(p_learner uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('internal',coalesce(bool_or(l.internal),false),'version',coalesce(sum(l.version),0))
 FROM console_identities_v1() i LEFT JOIN learner_observation_labels l ON l.learner_id=i.id
 WHERE i.canonical_id=(SELECT canonical_id FROM console_identities_v1() WHERE id=p_learner)
$$;
CREATE FUNCTION console_observation_label_save_v1(p_ref text,p_version integer,p_internal boolean,p_key uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid; current jsonb; prior observation_label_operations%ROWTYPE; result jsonb;
BEGIN
 IF p_ref IS NULL OR p_ref !~ '^u[1-9][0-9]{0,18}$' OR p_version IS NULL OR p_version<0 OR p_internal IS NULL OR p_key IS NULL OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'invalid_observation_label';END IF;
 SELECT i.canonical_id INTO who FROM learner_observation_names n JOIN console_identities_v1() i ON i.id=n.learner_id WHERE 'u'||n.number=p_ref;
 IF who IS NULL THEN RAISE EXCEPTION 'observation_not_found';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('observation-label:'||who::text,0));
 SELECT * INTO prior FROM observation_label_operations WHERE key=p_key;
 IF FOUND THEN
  IF prior.learner_id<>who OR prior.version<>p_version OR prior.internal<>p_internal OR prior.reason<>trim(p_reason) THEN RAISE EXCEPTION 'observation_idempotency_conflict';END IF;
  RETURN prior.result;
 END IF;
 current:=console_observation_label_v1(who);
 IF (current->>'version')::integer<>p_version THEN RAISE EXCEPTION 'observation_version_conflict';END IF;
 -- Clear inherited labels too, so unmarking an account also unmarks its claimed guest.
 UPDATE learner_observation_labels SET internal=false,updated_at=now() WHERE learner_id IN(SELECT id FROM console_identities_v1() WHERE canonical_id=who);
 INSERT INTO learner_observation_labels(learner_id,internal,version) VALUES(who,p_internal,1)
 ON CONFLICT(learner_id) DO UPDATE SET internal=excluded.internal,version=learner_observation_labels.version+1,updated_at=now();
 result:=console_observation_label_v1(who);
 INSERT INTO observation_label_operations(key,learner_id,version,internal,reason,result) VALUES(p_key,who,p_version,p_internal,trim(p_reason),result);
 RETURN result;
END $$;
CREATE FUNCTION learner_is_internal_observation_v1() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM console_excluded_identities_v1() WHERE id=app_current_learner_id())
$$;
CREATE FUNCTION record_note_read_v1(p_session uuid,p_section uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM course_sessions s JOIN course_note_sections n ON n.session_id=s.id JOIN workspaces w ON w.id=s.workspace_id
 WHERE s.id=p_session AND n.id=p_section AND n.state='ready' AND n.note_id IS NOT NULL
 AND s.learner_id=app_current_learner_id() AND s.workspace_id=app_current_workspace_id() AND w.deleted_at IS NULL) THEN RAISE EXCEPTION 'note_read_not_found';END IF;
 INSERT INTO course_note_read_days(learner_id,session_id,day) VALUES(app_current_learner_id(),p_session,(now() AT TIME ZONE 'Asia/Shanghai')::date) ON CONFLICT DO NOTHING;
END $$;

CREATE FUNCTION console_learning_report_v1(p_from timestamptz,p_to timestamptz,p_include_internal boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()),
 events AS MATERIALIZED(SELECT i.canonical_id AS learner_id,e.at,e.kind FROM (
 SELECT a.learner_id,r.answered_at AS at,'answer' AS kind FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
 UNION ALL SELECT learner_id,reviewed_at,'review' FROM review_logs
 ) e JOIN ids i ON i.id=e.learner_id WHERE e.at<p_to AND (p_include_internal OR NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=e.learner_id))),
 firsts AS(SELECT learner_id,min(at) AS at FROM events GROUP BY learner_id),
 buckets AS(SELECT generate_series(date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_from AT TIME ZONE 'Asia/Shanghai'),date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_to AT TIME ZONE 'Asia/Shanghai'),CASE WHEN p_to-p_from<=interval '1 day' THEN interval '1 hour' ELSE interval '1 day' END) AS at)
 SELECT jsonb_build_object('learners',(SELECT count(DISTINCT learner_id) FROM events WHERE at>=p_from),'newLearners',(SELECT count(*) FROM firsts WHERE at>=p_from),
 'answers',(SELECT count(*) FROM events WHERE at>=p_from AND kind='answer'),'reviews',(SELECT count(*) FROM events WHERE at>=p_from AND kind='review'),
 'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'learners',(SELECT count(DISTINCT learner_id) FROM events e WHERE e.at>=p_from AND date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,e.at AT TIME ZONE 'Asia/Shanghai')=b.at),'newLearners',(SELECT count(*) FROM firsts f WHERE f.at>=p_from AND date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,f.at AT TIME ZONE 'Asia/Shanghai')=b.at)) ORDER BY b.at) FROM buckets b),
 'from',p_from,'asOf',p_to,'coverage','已保存作答或闪卡复习；合并身份去重；默认排除内部验收')
$$;
CREATE OR REPLACE FUNCTION console_learning_v2(p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT console_learning_report_v1(p_from,p_to,false) $$;

CREATE FUNCTION admin_observation_retention_v1(p_from date,p_to date,p_as_of timestamptz,p_basis text,p_include_internal boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE today date:=(p_as_of AT TIME ZONE 'Asia/Shanghai')::date; result jsonb;
BEGIN
 IF p_from IS NULL OR p_to IS NULL OR p_as_of IS NULL OR NOT isfinite(p_as_of) OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<=p_from OR p_to-p_from>366 OR p_to>today+1 OR p_basis IS NULL OR p_basis NOT IN('first_recorded_learning_day','first_recorded_note_read_day') OR p_include_internal IS NULL THEN RAISE EXCEPTION 'invalid_retention_range';END IF;
 IF (SELECT count(*) FROM console_identities_v1())<>(SELECT count(*) FROM learners) THEN RAISE EXCEPTION 'retention_identity_cycle';END IF;
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), events AS (
 SELECT a.learner_id,r.answered_at AS at FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE p_basis='first_recorded_learning_day'
 UNION ALL SELECT learner_id,reviewed_at FROM review_logs WHERE p_basis='first_recorded_learning_day'
 UNION ALL SELECT learner_id,first_read_at FROM course_note_read_days WHERE p_basis='first_recorded_note_read_day'
 ), days AS (
 SELECT DISTINCT i.canonical_id AS learner_id,(e.at AT TIME ZONE 'Asia/Shanghai')::date AS day FROM events e JOIN ids i ON i.id=e.learner_id
 WHERE e.at<=p_as_of AND (p_include_internal OR NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=e.learner_id))
 ), firsts AS(SELECT learner_id,min(day) AS day FROM days GROUP BY learner_id),
 counts AS(SELECT c.day,w.offset_day,count(f.learner_id) AS learners,count(d.learner_id) AS retained FROM (SELECT p_from+n AS day FROM generate_series(0,p_to-p_from-1) n) c CROSS JOIN(VALUES(1),(7),(30)) w(offset_day) LEFT JOIN firsts f ON f.day=c.day LEFT JOIN days d ON d.learner_id=f.learner_id AND d.day=c.day+w.offset_day GROUP BY c.day,w.offset_day),
 cohorts AS(SELECT day,max(learners) AS learners,jsonb_agg(jsonb_build_object('day',offset_day,'state',CASE WHEN day+offset_day<today THEN 'observed' ELSE 'pending' END,'retained',CASE WHEN day+offset_day<today THEN retained ELSE NULL END,'rate',CASE WHEN day+offset_day<today AND learners>0 THEN retained::numeric/learners ELSE NULL END) ORDER BY offset_day) AS retention FROM counts GROUP BY day)
 SELECT jsonb_build_object('schemaVersion',1,'basis',p_basis,'timeZone','Asia/Shanghai','cohorts',jsonb_agg(jsonb_build_object('day',day,'learners',learners,'smallSample',learners<20,'retention',retention) ORDER BY day)) INTO result FROM cohorts;
 RETURN result;
END $$;
CREATE OR REPLACE FUNCTION admin_learning_retention_v1(p_from date,p_to date,p_as_of timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT admin_observation_retention_v1(p_from,p_to,p_as_of,'first_recorded_learning_day',false) $$;

CREATE FUNCTION console_growth_activation_v1(p_days integer,p_include_internal boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE stamp timestamptz:=now(); today date:=(now() AT TIME ZONE 'Asia/Shanghai')::date; since timestamptz; result jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) OR p_include_internal IS NULL THEN RAISE EXCEPTION 'invalid_growth_range';END IF;
 since:=((today-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 WITH excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()), samples AS (
 SELECT d.id,d.created_at AS uploaded,v.parsed_at,
 CASE WHEN EXISTS(SELECT 1 FROM learning_preparations p WHERE p.document_version_id=v.id AND p.document_kind='questions') THEN 'questions'
 WHEN v.parser LIKE '%ocr%' OR d.mime_type LIKE 'image/%' OR EXISTS(SELECT 1 FROM document_ocr_basic_results o WHERE o.document_version_id=v.id) THEN 'scan'
 WHEN d.mime_type='text/plain' THEN 'text' ELSE 'document' END AS kind,
 (SELECT min(p.published_at) FROM question_auto_publications p JOIN question_sources s ON s.question_version_id=p.question_version_id AND s.workspace_id=p.workspace_id WHERE s.document_version_id=v.id AND p.published_at>=d.created_at) AS first_question,
 (SELECT min(r.answered_at) FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id JOIN console_identities_v1() ai ON ai.id=a.learner_id JOIN console_identities_v1() di ON di.id=d.created_by_learner_id AND di.canonical_id=ai.canonical_id WHERE r.workspace_id=d.workspace_id AND r.answered_at>=d.created_at AND EXISTS(SELECT 1 FROM question_sources s WHERE s.question_version_id=r.question_version_id AND s.document_version_id=v.id)) AS first_answer
 FROM documents d JOIN document_versions v ON v.id=d.current_version_id
 WHERE d.created_at>=since AND d.created_at<=stamp AND d.deleted_at IS NULL AND d.created_by_learner_id IS NOT NULL
 AND (p_include_internal OR d.created_by_learner_id NOT IN(SELECT id FROM excluded))
 ), latency AS(SELECT kind,count(*) AS submissions,count(parsed_at) AS parsed,count(first_question) AS ready,count(first_answer) AS answered,
 percentile_cont(.5) WITHIN GROUP(ORDER BY extract(epoch FROM parsed_at-uploaded)) FILTER(WHERE parsed_at>=uploaded) AS "parseP50Seconds",
 percentile_cont(.9) WITHIN GROUP(ORDER BY extract(epoch FROM parsed_at-uploaded)) FILTER(WHERE parsed_at>=uploaded) AS "parseP90Seconds",
 percentile_cont(.5) WITHIN GROUP(ORDER BY extract(epoch FROM first_question-uploaded)) FILTER(WHERE first_question IS NOT NULL) AS "firstQuestionP50Seconds",
 percentile_cont(.9) WITHIN GROUP(ORDER BY extract(epoch FROM first_question-uploaded)) FILTER(WHERE first_question IS NOT NULL) AS "firstQuestionP90Seconds",
 percentile_cont(.5) WITHIN GROUP(ORDER BY extract(epoch FROM first_answer-uploaded)) FILTER(WHERE first_answer IS NOT NULL) AS "firstAnswerP50Seconds" FROM samples GROUP BY kind)
 SELECT jsonb_build_object('latency',coalesce(jsonb_agg(l ORDER BY kind),'[]'::jsonb)) INTO result FROM latency l;
 RETURN result||jsonb_build_object('learning',console_learning_report_v1(since,stamp,p_include_internal),'retention',admin_observation_retention_v1(today-(p_days-1),today+1,stamp,'first_recorded_learning_day',p_include_internal),'noteRetention',admin_observation_retention_v1(today-(p_days-1),today+1,stamp,'first_recorded_note_read_day',p_include_internal),'requests',(SELECT count(*) FROM console_requests_v2(since,stamp) r WHERE p_include_internal OR NOT EXISTS(SELECT 1 FROM learner_observation_names n JOIN console_excluded_identities_v1() x ON x.id=n.learner_id WHERE 'u'||n.number=console_request_initiator_v1(r.source,r.id)->>'ref')),'includeInternal',p_include_internal,'asOf',stamp,'from',since);
END $$;

-- Enrich the roster without hiding accounts or changing financial/audit reports.
ALTER FUNCTION console_read_v1(text,integer,integer,text,text,uuid) RENAME TO console_read_before_activation_v1;
CREATE FUNCTION console_read_v1(p_kind text,p_days integer,p_page integer,p_state text,p_type text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 result:=console_read_before_activation_v1(p_kind,p_days,p_page,p_state,p_type,p_id);
 IF p_kind='presence' THEN
  RETURN result||jsonb_build_object('items',coalesce((SELECT jsonb_agg(item||jsonb_build_object('observation',console_observation_label_v1(n.learner_id)) ORDER BY ordinal) FROM jsonb_array_elements(result->'items') WITH ORDINALITY t(item,ordinal) JOIN learner_observation_names n ON 'u'||n.number=item->>'ref'),'[]'::jsonb));
 END IF;
 RETURN result;
END $$;
-- Keep the existing integrity check aligned with the same excluded population.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('console_accuracy_v1(integer)'::regprocedure);
 definition:=replace(definition,'FROM responses WHERE answered_at>=since AND answered_at<now()', 'FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE r.answered_at>=since AND r.answered_at<now() AND NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=a.learner_id)');
 definition:=replace(definition,'FROM review_logs WHERE reviewed_at>=since AND reviewed_at<now()', 'FROM review_logs r WHERE r.reviewed_at>=since AND r.reviewed_at<now() AND NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=r.learner_id)');
 EXECUTE definition;
END $$;
REVOKE ALL ON FUNCTION console_excluded_identities_v1(),console_observation_label_v1(uuid),console_observation_label_save_v1(text,integer,boolean,uuid,text),learner_is_internal_observation_v1(),record_note_read_v1(uuid,uuid),console_learning_report_v1(timestamptz,timestamptz,boolean),admin_observation_retention_v1(date,date,timestamptz,text,boolean),console_growth_activation_v1(integer,boolean),console_read_v1(text,integer,integer,text,text,uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_before_activation_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid),console_growth_activation_v1(integer,boolean) TO %I',r.rolname);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_settings_v1(integer,boolean)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION console_observation_label_save_v1(text,integer,boolean,uuid,text) TO %I',r.rolname);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'record_activity_v3(uuid,text,boolean,boolean,bigint)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION record_note_read_v1(uuid,uuid),learner_is_internal_observation_v1() TO %I',r.rolname);END LOOP;
END $$;

CREATE FUNCTION console_growth_exclusions_v1() RETURNS TABLE(id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT * FROM console_excluded_identities_v1() $$;
REVOKE ALL ON FUNCTION console_growth_exclusions_v1() FROM PUBLIC;

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_growth_exclusions_v1() TO %I',r.rolname);END LOOP;
END $$;
