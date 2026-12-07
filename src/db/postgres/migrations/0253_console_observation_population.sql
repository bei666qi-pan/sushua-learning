-- Identity numbers are durable references, not a population counter. Keep raw facts intact.
CREATE FUNCTION console_population_v1(p_include_internal boolean DEFAULT false,p_include_empty boolean DEFAULT false)
RETURNS TABLE(learner_id uuid,ref text,name text,kind text,online boolean,active boolean,last_seen_at timestamptz,path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), observed AS MATERIALIZED(
  SELECT DISTINCT i.canonical_id FROM ids i JOIN (
   SELECT learner_id FROM learner_presence
   UNION ALL SELECT learner_id FROM learner_page_events
   UNION ALL SELECT learner_id FROM learner_activity_days
   UNION ALL SELECT learner_id FROM attempts
   UNION ALL SELECT learner_id FROM review_logs
   UNION ALL SELECT created_by_learner_id FROM documents
   UNION ALL SELECT learner_id FROM learning_preparations
   UNION ALL SELECT learner_id FROM jobs
   UNION ALL SELECT learner_id FROM course_sessions
   UNION ALL SELECT learner_id FROM course_jobs
   UNION ALL SELECT learner_id FROM course_link_batches
   UNION ALL SELECT learner_id FROM course_artifacts
   UNION ALL SELECT learner_id FROM course_note_read_days
  ) e ON e.learner_id=i.id
 )
 SELECT p.* FROM console_presence_people_v1() p
 WHERE (p_include_internal OR NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=p.learner_id))
 AND (p_include_empty OR p.kind='registered' OR p.learner_id IN(SELECT canonical_id FROM observed))
$$;
REVOKE ALL ON FUNCTION console_population_v1(boolean,boolean) FROM PUBLIC;

-- Apply the population filter BEFORE pagination and totals. Lookup preserves management access.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('admin_presence_before_account_usage_v1(text,integer,text,integer)'::regprocedure);previous:=definition;
 definition:=replace(definition,'''all'',''offline'',''lookup''','''all'',''offline'',''lookup'',''internal''');
 definition:=replace(definition,'WITH people AS MATERIALIZED(SELECT * FROM console_presence_people_v1()),',
 'WITH people AS MATERIALIZED(SELECT * FROM console_population_v1(p_state IN(''lookup'',''internal''),p_state=''lookup'') p WHERE p_state<>''internal'' OR EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=p.learner_id)),');
 IF definition=previous OR position('console_population_v1' IN definition)=0 THEN RAISE EXCEPTION 'presence_population_boundary_missing';END IF;
 EXECUTE definition;
 definition:=pg_get_functiondef('console_attention_v2()'::regprocedure);
 definition:=replace(definition,'FROM console_presence_people_v1() WHERE online','FROM console_population_v1() WHERE online');EXECUTE definition;
 definition:=pg_get_functiondef('console_accuracy_v1(integer)'::regprocedure);
 definition:=replace(definition,'FROM console_presence_people_v1() WHERE online','FROM console_population_v1() WHERE online');EXECUTE definition;
END $$;

-- Business requests keep their raw projection for diagnostics and explicit internal comparisons.
-- Lists, summaries, modules and trends share a single exclusion predicate before aggregation.
CREATE FUNCTION console_request_internal_v1(p_source text,p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM learner_observation_names n JOIN console_excluded_identities_v1() x ON x.id=n.learner_id
 WHERE 'u'||n.number=console_request_initiator_v1(p_source,p_id)->>'ref')
$$;
REVOKE ALL ON FUNCTION console_request_internal_v1(text,uuid) FROM PUBLIC;
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('console_business_v2(integer,integer,text,text,uuid)'::regprocedure);previous:=definition;
 definition:=replace(definition,'OR (p_id IS NULL AND (p_type=',
 'OR (p_id IS NULL AND NOT console_request_internal_v1(r.source,r.id) AND (p_type=');
 IF definition=previous THEN RAISE EXCEPTION 'business_population_boundary_missing';END IF;EXECUTE definition;
 definition:=pg_get_functiondef('console_business_previous_v2(timestamptz,timestamptz)'::regprocedure);
 definition:=replace(definition,'FROM console_requests_v2(p_from,p_to)','FROM console_requests_v2(p_from,p_to) r WHERE NOT console_request_internal_v1(r.source,r.id)');EXECUTE definition;
END $$;

-- Stay totals, daily averages, buckets and returned-stay use the same external facts.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('admin_learning_stay_v1(integer)'::regprocedure);previous:=definition;
 definition:=replace(definition,'FROM learner_activity_days','FROM activity');
 definition:=replace(definition,'WITH RECURSIVE identities(id, canonical_id) AS (',
 'WITH RECURSIVE activity AS MATERIALIZED(SELECT * FROM learner_activity_days a WHERE NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=a.learner_id)), identities(id, canonical_id) AS (');
 definition:=replace(definition,'WHERE e.at <= as_of','WHERE e.at <= as_of AND NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=e.learner_id)');
 definition:=replace(definition,'FROM console_presence_people_v1() WHERE online','FROM console_population_v1() WHERE online');
 IF definition=previous THEN RAISE EXCEPTION 'stay_population_boundary_missing';END IF;EXECUTE definition;
END $$;

-- Older overview/learning endpoints must agree with the dashboard's saved-learning report.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('console_read_before_experience_v1(text,integer,integer,text,text,uuid)'::regprocedure);previous:=definition;
 definition:=regexp_replace(definition,'FROM raw_events e JOIN identities i ON i\.id\s*=\s*e\.learner_id\)',
 'FROM raw_events e JOIN identities i ON i.id=e.learner_id WHERE NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=e.learner_id))');
 definition:=replace(definition,'FROM responses WHERE answered_at',
 'FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=a.learner_id) AND answered_at');
 definition:=replace(definition,'FROM review_logs WHERE reviewed_at',
 'FROM review_logs r WHERE NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=r.learner_id) AND reviewed_at');
 definition:=replace(definition,'public.responses r ON r.id=s.response_id WHERE r.answered_at',
 'public.responses r ON r.id=s.response_id JOIN public.attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE NOT EXISTS(SELECT 1 FROM public.console_excluded_identities_v1() x WHERE x.id=a.learner_id) AND r.answered_at');
 IF definition=previous THEN RAISE EXCEPTION 'legacy_learning_population_boundary_missing';END IF;EXECUTE definition;
 definition:=pg_get_functiondef('admin_operations_base_v1(integer)'::regprocedure);previous:=definition;
 definition:=replace(definition,'FROM learner_presence WHERE last_seen_at>=at-interval ''45 seconds''','FROM console_population_v1() WHERE online');
 definition:=replace(definition,'SELECT learner_id,sum(active_seconds) AS seconds FROM learner_activity_days WHERE day BETWEEN today-(p_days-1) AND today GROUP BY learner_id',
 'SELECT i.canonical_id,sum(a.active_seconds) AS seconds FROM learner_activity_days a JOIN console_identities_v1() i ON i.id=a.learner_id WHERE day BETWEEN today-(p_days-1) AND today AND NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=a.learner_id) GROUP BY i.canonical_id');
 IF definition=previous THEN RAISE EXCEPTION 'legacy_activity_population_boundary_missing';END IF;EXECUTE definition;
END $$;
