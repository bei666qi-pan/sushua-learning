-- Include confirmed bank use even when a browser heartbeat never arrived.
-- Keep identity references, merge rules and live presence semantics unchanged.
CREATE OR REPLACE FUNCTION console_population_v1(p_include_internal boolean DEFAULT false,p_include_empty boolean DEFAULT false)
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
   UNION ALL SELECT learner_id FROM public_bank_observation_days WHERE answers>0
  ) e ON e.learner_id=i.id
 )
 SELECT p.* FROM console_presence_people_v1() p
 WHERE (p_include_internal OR NOT EXISTS(SELECT 1 FROM console_excluded_identities_v1() x WHERE x.id=p.learner_id))
 AND (p_include_empty OR p.kind='registered' OR p.learner_id IN(SELECT canonical_id FROM observed))
$$;
REVOKE ALL ON FUNCTION console_population_v1(boolean,boolean) FROM PUBLIC;

