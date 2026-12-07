-- Public-bank progress remains local. Store only a deduplicated activity receipt.
CREATE TABLE bank_answer_activity (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 answer_key text NOT NULL CHECK(answer_key ~ '^[a-f0-9-]{36}:[1-9][0-9]{0,14}$'),
 duration_ms integer NOT NULL CHECK(duration_ms BETWEEN 0 AND 86400000),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,answer_key)
);
CREATE INDEX bank_answer_activity_recorded ON bank_answer_activity(recorded_at,learner_id);
ALTER TABLE bank_answer_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_answer_activity FORCE ROW LEVEL SECURITY;
REVOKE ALL ON bank_answer_activity FROM PUBLIC;
CREATE FUNCTION record_bank_answer_v1(p_key text,p_duration integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id();
BEGIN
 IF who IS NULL OR NOT EXISTS(SELECT 1 FROM learners WHERE id=who) THEN RAISE EXCEPTION 'activity_identity_required'; END IF;
 IF p_key IS NULL OR p_key !~ '^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}:[1-9][0-9]{0,14}$' OR p_duration IS NULL OR p_duration<0 OR p_duration>86400000 THEN RAISE EXCEPTION 'invalid_answer_activity'; END IF;
 INSERT INTO bank_answer_activity(learner_id,answer_key,duration_ms) VALUES(who,p_key,p_duration) ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION record_bank_answer_v1(text,integer) FROM PUBLIC;
CREATE FUNCTION admin_usage_summary_v1(p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1,7,30,90) THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 RETURN (WITH answers AS (
  SELECT a.learner_id,r.duration_ms FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE r.answered_at>=since
  UNION ALL SELECT learner_id,duration_ms FROM bank_answer_activity WHERE recorded_at>=since
 ) SELECT jsonb_build_object(
  'answers',count(*),'learners',count(DISTINCT learner_id),'answerSeconds',sum(duration_ms)::numeric/1000,
  'materialAnswers',(SELECT count(*) FROM responses WHERE answered_at>=since),
  'bankAnswers',(SELECT count(*) FROM bank_answer_activity WHERE recorded_at>=since),
  'aiCalls',(SELECT count(*) FROM ai_budget_reservations WHERE state='settled' AND created_at>=since),
  'parsedDocuments',(SELECT count(DISTINCT resource_id) FROM jobs WHERE type='document.parse' AND state IN ('succeeded','partially_succeeded') AND requested_at>=since),
  'from',since,'asOf',now()) FROM answers);
END $$;
REVOKE ALL ON FUNCTION admin_usage_summary_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'learner_presence','INSERT') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION record_bank_answer_v1(text,integer) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION admin_usage_summary_v1(integer) TO %I',r.rolname);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION admin_user_usage_v1(p_learner uuid,p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1,7,30) THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 RETURN jsonb_build_object(
  'aiCalls',(SELECT count(*) FROM ai_budget_reservations WHERE learner_id=p_learner AND state='settled' AND created_at>=since),
  'parsedDocuments',(SELECT count(DISTINCT resource_id) FROM jobs WHERE learner_id=p_learner AND type='document.parse' AND state IN ('succeeded','partially_succeeded') AND requested_at>=since),
  'answers',((SELECT count(*) FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id=p_learner AND r.answered_at>=since)+(SELECT count(*) FROM bank_answer_activity WHERE learner_id=p_learner AND recorded_at>=since)),
  'answerSeconds',(SELECT sum(duration_ms)::numeric/1000 FROM (SELECT r.duration_ms FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id=p_learner AND r.answered_at>=since UNION ALL SELECT duration_ms FROM bank_answer_activity WHERE learner_id=p_learner AND recorded_at>=since) t),
  'source',(SELECT source FROM learner_visit_sources WHERE learner_id=p_learner),
  'sourceRecordedAt',(SELECT recorded_at FROM learner_visit_sources WHERE learner_id=p_learner),
  'days',p_days,'durationBasis','submitted_answer_elapsed','aiBasis','settled_provider_calls');
END $$;
