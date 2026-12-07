-- Earliest retained observations are coverage evidence, not proof of zero before collection.
CREATE FUNCTION console_coverage_v2() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object(
 'learningFrom',least((SELECT min(answered_at) FROM responses),(SELECT min(reviewed_at) FROM review_logs)),
 'requestsFrom',least((SELECT min(created_at) FROM learning_preparations),(SELECT min(created_at) FROM course_jobs),(SELECT min(created_at) FROM documents),(SELECT min(requested_at) FROM jobs WHERE type='flashcards.generate')),
 'costsFrom',(SELECT min(created_at) FROM ai_budget_reservations))
$$;
REVOKE ALL ON FUNCTION console_coverage_v2() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('sushua_console_read','sushua_console_local_read') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_coverage_v2() TO %I',r.rolname); END LOOP; END $$;
