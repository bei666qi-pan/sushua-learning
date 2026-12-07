-- Display ordinals describe the current observed guest population, never account identity.
ALTER FUNCTION console_population_v1(boolean,boolean) RENAME TO console_population_before_guest_names_v1;
-- Share activity evidence without evaluating live presence for every display name.
CREATE FUNCTION console_observed_identities_v1() RETURNS TABLE(canonical_id uuid)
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
   UNION ALL SELECT learner_id FROM public_bank_observation_days WHERE answers>0
  ) e ON e.learner_id=i.id
 )
 SELECT canonical_id FROM observed
$$;
REVOKE ALL ON FUNCTION console_observed_identities_v1() FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_population_before_guest_names_v1(p_include_internal boolean DEFAULT false,p_include_empty boolean DEFAULT false)
RETURNS TABLE(learner_id uuid,ref text,name text,kind text,online boolean,active boolean,last_seen_at timestamptz,path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH observed AS MATERIALIZED(SELECT canonical_id FROM console_observed_identities_v1())
 SELECT p.* FROM console_presence_people_v1() p
 WHERE (p_include_internal OR NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=p.learner_id))
 AND (p_include_empty OR p.kind='registered' OR p.learner_id IN(SELECT canonical_id FROM observed))
$$;
REVOKE ALL ON FUNCTION console_population_before_guest_names_v1(boolean,boolean) FROM PUBLIC;

CREATE FUNCTION console_guest_names_v1() RETURNS TABLE(learner_id uuid,name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH observed AS MATERIALIZED(SELECT canonical_id FROM console_observed_identities_v1()),
 excluded AS MATERIALIZED(SELECT id FROM console_excluded_identities_v1()), guests AS MATERIALIZED (
  SELECT l.id AS learner_id,n.number,EXISTS(SELECT 1 FROM excluded x WHERE x.id=l.id) AS internal
  FROM learners l JOIN learner_observation_names n ON n.learner_id=l.id
  WHERE l.user_id IS NULL AND l.merged_into_id IS NULL AND l.id IN(SELECT canonical_id FROM observed)
 )
 SELECT learner_id,(CASE WHEN internal THEN '测试游客' ELSE '游客' END)||
  row_number() OVER(PARTITION BY internal ORDER BY number) FROM guests
$$;
REVOKE ALL ON FUNCTION console_guest_names_v1() FROM PUBLIC;

CREATE FUNCTION console_population_v1(p_include_internal boolean DEFAULT false,p_include_empty boolean DEFAULT false)
RETURNS TABLE(learner_id uuid,ref text,name text,kind text,online boolean,active boolean,last_seen_at timestamptz,path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT p.learner_id,p.ref,CASE WHEN p.kind='guest' THEN coalesce(n.name,'未使用游客') ELSE p.name END,
  p.kind,p.online,p.active,p.last_seen_at,p.path
 FROM console_population_before_guest_names_v1(p_include_internal,p_include_empty) p
 LEFT JOIN console_guest_names_v1() n ON n.learner_id=p.learner_id
$$;
REVOKE ALL ON FUNCTION console_population_v1(boolean,boolean) FROM PUBLIC;

-- List and lookup share names; newest identities first keeps the full list consecutive.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('admin_presence_before_account_usage_v1(text,integer,text,integer)'::regprocedure);
 IF position('ORDER BY online DESC,last_seen_at DESC NULLS LAST,learner_id' IN definition)=0
 OR position('ORDER BY p.online DESC,p.last_seen_at DESC NULLS LAST,p.learner_id' IN definition)=0
 THEN RAISE EXCEPTION 'guest_display_order_boundary_missing'; END IF;
 definition:=replace(definition,'ORDER BY online DESC,last_seen_at DESC NULLS LAST,learner_id','ORDER BY substring(ref FROM 2)::bigint DESC');
 definition:=replace(definition,'ORDER BY p.online DESC,p.last_seen_at DESC NULLS LAST,p.learner_id','ORDER BY substring(p.ref FROM 2)::bigint DESC');
 EXECUTE definition;
 -- Resolve display names only after the existing initiator has resolved canonical identity.
 definition:=pg_get_functiondef('console_request_initiator_v1(text,uuid)'::regprocedure);
 IF position('''游客''||n.number' IN definition)=0 THEN RAISE EXCEPTION 'guest_initiator_name_boundary_missing'; END IF;
 definition:=replace(definition,'''游客''||n.number','coalesce((SELECT g.name FROM console_guest_names_v1() g WHERE g.learner_id=l.id),''未使用游客'')');
 EXECUTE definition;
END $$;

-- Preserve any pre-existing explicit reader grants on the replaced public boundary.
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_population_before_guest_names_v1(boolean,boolean)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_population_v1(boolean,boolean) TO %I',r.rolname);
 END LOOP;
END $$;
