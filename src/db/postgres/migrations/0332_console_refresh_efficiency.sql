-- Count identities without rendering names, and aggregate tabs once per snapshot.
-- PostgreSQL DISTINCT ON + materialized CTEs preserve the existing tie/order rules.
CREATE FUNCTION console_request_learner_v1(p_source text,p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT CASE p_source
  WHEN 'preparation' THEN (SELECT learner_id FROM learning_preparations WHERE id=p_id)
  WHEN 'course' THEN coalesce((SELECT learner_id FROM course_sessions WHERE id=p_id),(SELECT learner_id FROM course_jobs WHERE id=p_id))
  WHEN 'flashcards' THEN (SELECT learner_id FROM jobs WHERE id=p_id AND type='flashcards.generate')
  WHEN 'link' THEN (SELECT learner_id FROM course_link_batches WHERE id=p_id)
  WHEN 'document' THEN (SELECT created_by_learner_id FROM documents WHERE id=p_id)
 END
$$;
REVOKE ALL ON FUNCTION console_request_learner_v1(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_request_initiator_v1(p_source text,p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH actor AS (SELECT console_request_learner_v1(p_source,p_id) AS learner_id)
 SELECT jsonb_build_object('ref','u'||n.number,
  'name',CASE WHEN l.user_id IS NULL THEN coalesce((SELECT g.name FROM console_guest_names_v1() g WHERE g.learner_id=l.id),'未使用游客') ELSE coalesce(nullif(u.name,''),'账号'||n.number) END,
  'kind',CASE WHEN l.user_id IS NULL THEN 'guest' ELSE 'registered' END)
 FROM actor a JOIN console_identities_v1() i ON i.id=a.learner_id
 JOIN learners l ON l.id=i.canonical_id JOIN learner_observation_names n ON n.learner_id=l.id
 LEFT JOIN users u ON u.id=l.user_id
$$;

CREATE OR REPLACE FUNCTION console_request_internal_v1(p_source text,p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH actor AS MATERIALIZED(SELECT console_request_learner_v1(p_source,p_id) AS learner_id)
 SELECT EXISTS(SELECT 1 FROM actor a JOIN console_excluded_identities_v1() x ON x.id=a.learner_id)
$$;

DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_growth_activation_v1(integer,boolean)'::regprocedure);previous:=definition;
 definition:=replace(definition,
  'NOT EXISTS(SELECT 1 FROM learner_observation_names n JOIN console_excluded_identities_v1() x ON x.id=n.learner_id WHERE ''u''||n.number=console_request_initiator_v1(r.source,r.id)->>''ref'')',
  'NOT console_request_internal_v1(r.source,r.id)');
 IF definition=previous THEN RAISE EXCEPTION 'growth_identity_boundary_missing';END IF;
 EXECUTE definition;
END $$;

CREATE OR REPLACE FUNCTION console_presence_people_v1()
RETURNS TABLE(learner_id uuid,ref text,name text,kind text,online boolean,active boolean,last_seen_at timestamptz,path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH identities AS MATERIALIZED(SELECT * FROM console_identities_v1()), pulses AS (
  SELECT i.canonical_id,max(p.last_seen_at) AS last_seen
  FROM learner_presence p JOIN identities i ON i.id=p.learner_id GROUP BY i.canonical_id
 ), tab_rows AS MATERIALIZED(
  SELECT i.canonical_id,t.* FROM learner_presence_tabs t JOIN identities i ON i.id=t.learner_id
 ), tabs AS (
  SELECT canonical_id,bool_or(visible AND seen_at BETWEEN now()-interval '45 seconds' AND now()) AS online,
   bool_or(visible AND active AND seen_at BETWEEN now()-interval '45 seconds' AND now()) AS active
  FROM tab_rows GROUP BY canonical_id
 ), latest AS (
  SELECT DISTINCT ON(canonical_id) canonical_id,path FROM tab_rows
  ORDER BY canonical_id,(visible AND seen_at>=now()-interval '45 seconds') DESC,seen_at DESC,tab_id
 )
 SELECT l.id,'u'||n.number,CASE WHEN l.user_id IS NULL THEN '游客'||n.number ELSE coalesce(nullif(u.name,''),'账号'||n.number) END,
  CASE WHEN l.user_id IS NULL THEN 'guest' ELSE 'registered' END,
  coalesce(t.online,p.last_seen BETWEEN now()-interval '45 seconds' AND now(),false),coalesce(t.active,false),p.last_seen,x.path
 FROM learners l JOIN learner_observation_names n ON n.learner_id=l.id LEFT JOIN users u ON u.id=l.user_id
 LEFT JOIN pulses p ON p.canonical_id=l.id LEFT JOIN tabs t ON t.canonical_id=l.id
 LEFT JOIN latest x ON x.canonical_id=l.id WHERE l.merged_into_id IS NULL
$$;

-- Keep the legacy endpoint external-only; growth can explicitly include test users.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('admin_learning_stay_v1(integer)'::regprocedure);
 definition:=replace(definition,'admin_learning_stay_v1(p_days integer)','admin_learning_stay_v2(p_days integer, p_include_internal boolean)');
 IF position('admin_learning_stay_v2' IN definition)=0 THEN RAISE EXCEPTION 'stay_signature_boundary_missing';END IF;
 definition:=replace(definition,'IF p_days IS NULL OR','IF p_include_internal IS NULL OR p_days IS NULL OR');
 previous:=definition;
 definition:=replace(definition,'NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=a.learner_id)',
  '(p_include_internal OR NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=a.learner_id))');
 definition:=replace(definition,'NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=e.learner_id)',
  '(p_include_internal OR NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=e.learner_id))');
 IF definition=previous THEN RAISE EXCEPTION 'stay_filter_boundary_missing';END IF;
 definition:=replace(definition,'console_population_v1() WHERE online','console_population_v1(p_include_internal,false) WHERE online');
 EXECUTE definition;
END $$;
REVOKE ALL ON FUNCTION admin_learning_stay_v2(integer,boolean) FROM PUBLIC;
CREATE OR REPLACE FUNCTION admin_learning_stay_v1(p_days integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT admin_learning_stay_v2(p_days,false)
$$;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper
  AND has_function_privilege(rolname,'console_growth_activation_v1(integer,boolean)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION admin_learning_stay_v2(integer,boolean) TO %I',r.rolname);
 END LOOP;
END $$;
