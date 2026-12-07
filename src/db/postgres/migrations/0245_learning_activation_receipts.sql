-- Preserve the previously applied activation migration; refine only its report/grants.
CREATE OR REPLACE FUNCTION console_growth_activation_v1(p_days integer,p_include_internal boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE stamp timestamptz:=now(); today date:=(now() AT TIME ZONE 'Asia/Shanghai')::date; since timestamptz; result jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) OR p_include_internal IS NULL THEN RAISE EXCEPTION 'invalid_growth_range';END IF;
 since:=((today-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 WITH excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()), samples AS (
 SELECT d.id,d.created_at AS uploaded,v.parsed_at,
 CASE WHEN EXISTS(SELECT 1 FROM learning_preparations p JOIN document_versions pv ON pv.id=p.document_version_id WHERE pv.document_id=d.id AND p.document_kind='questions') THEN 'questions'
 WHEN v.ocr OR d.mime_type LIKE 'image/%' OR EXISTS(SELECT 1 FROM document_ocr_basic_results o JOIN document_versions ov ON ov.id=o.document_version_id WHERE ov.document_id=d.id) THEN 'scan'
 WHEN d.mime_type='text/plain' THEN 'text' ELSE 'document' END AS kind,
 (SELECT min(p.published_at) FROM question_auto_publications p JOIN question_sources s ON s.question_version_id=p.question_version_id AND s.workspace_id=p.workspace_id JOIN document_versions sv ON sv.id=s.document_version_id WHERE sv.document_id=d.id AND p.published_at>=d.created_at) AS first_question,
 (SELECT min(r.answered_at) FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id JOIN console_identities_v1() ai ON ai.id=a.learner_id JOIN console_identities_v1() di ON di.id=d.created_by_learner_id AND di.canonical_id=ai.canonical_id WHERE r.workspace_id=d.workspace_id AND r.answered_at>=d.created_at AND EXISTS(SELECT 1 FROM question_sources s JOIN document_versions sv ON sv.id=s.document_version_id WHERE s.question_version_id=r.question_version_id AND sv.document_id=d.id)) AS first_answer
 FROM documents d JOIN LATERAL(SELECT min(parsed_at) AS parsed_at,bool_or(parser LIKE '%ocr%') AS ocr FROM document_versions WHERE document_id=d.id) v ON true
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

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_growth_exclusions_v1() TO %I',r.rolname);END LOOP;
END $$;

-- Administrator-maintained labels are not limited to the old 100-entry pilot list.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('console_course_loop_v1(timestamptz,timestamptz,uuid[])'::regprocedure);
 definition:=replace(definition,' OR cardinality(p_excluded)>100','');
 EXECUTE definition;
END $$;

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_settings_v1(integer,boolean)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_observation_label_save_v1(text,integer,boolean,uuid,text) TO %I',r.rolname);END LOOP;
END $$;
