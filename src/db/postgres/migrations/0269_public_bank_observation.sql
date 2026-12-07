-- Aggregate locally saved public-bank answers without collecting question content or answers.
CREATE TABLE public_bank_observation_sessions (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 session_id uuid NOT NULL,
 answers integer NOT NULL CHECK(answers BETWEEN 0 AND 10000),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (learner_id,session_id)
);
CREATE INDEX public_bank_observation_sessions_created ON public_bank_observation_sessions(learner_id,created_at);
CREATE TABLE public_bank_observation_days (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 day date NOT NULL, answers bigint NOT NULL CHECK(answers>=0),
 first_at timestamptz NOT NULL, last_at timestamptz NOT NULL,
 PRIMARY KEY (learner_id,day)
);
CREATE TABLE public_bank_observation_epoch (started_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public_bank_observation_epoch DEFAULT VALUES;
ALTER TABLE public_bank_observation_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_bank_observation_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE public_bank_observation_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_bank_observation_days FORCE ROW LEVEL SECURITY;
ALTER TABLE public_bank_observation_epoch ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_bank_observation_epoch FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public_bank_observation_sessions,public_bank_observation_days,public_bank_observation_epoch FROM PUBLIC;

CREATE FUNCTION record_public_bank_observation_v1(p_session uuid,p_answers integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); stamp timestamptz:=clock_timestamp(); today date:=(stamp AT TIME ZONE 'Asia/Shanghai')::date; previous integer; delta integer;
BEGIN
 IF who IS NULL OR NOT EXISTS(SELECT 1 FROM learners WHERE id=who) THEN RAISE EXCEPTION 'observation_identity_required'; END IF;
 IF p_session IS NULL OR p_answers IS NULL OR p_answers NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'invalid_bank_observation'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('public-bank-observation:'||who::text,0));
 IF NOT EXISTS(SELECT 1 FROM public_bank_observation_sessions WHERE learner_id=who AND session_id=p_session)
 AND (SELECT count(*) FROM public_bank_observation_sessions WHERE learner_id=who AND created_at>=date_trunc('day',stamp AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')>=300 THEN RAISE EXCEPTION 'bank_observation_limit'; END IF;
 INSERT INTO public_bank_observation_sessions(learner_id,session_id,answers,created_at,updated_at) VALUES(who,p_session,0,stamp,stamp) ON CONFLICT DO NOTHING;
 SELECT answers INTO previous FROM public_bank_observation_sessions WHERE learner_id=who AND session_id=p_session FOR UPDATE;
 delta:=greatest(0,p_answers-previous);
 IF delta=0 THEN RETURN; END IF;
 UPDATE public_bank_observation_sessions SET answers=p_answers,updated_at=stamp WHERE learner_id=who AND session_id=p_session;
 INSERT INTO public_bank_observation_days(learner_id,day,answers,first_at,last_at) VALUES(who,today,delta,stamp,stamp)
 ON CONFLICT(learner_id,day) DO UPDATE SET answers=public_bank_observation_days.answers+excluded.answers,last_at=excluded.last_at;
END $$;
REVOKE ALL ON FUNCTION record_public_bank_observation_v1(uuid,integer) FROM PUBLIC;

ALTER FUNCTION console_user_activity_v1(text,integer,integer) RENAME TO console_user_activity_before_bank_v1;
CREATE FUNCTION console_user_activity_v1(p_ref text,p_days integer,p_page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; who uuid; since date;
BEGIN
 result:=console_user_activity_before_bank_v1(p_ref,p_days,p_page);
 SELECT learner_id INTO who FROM learner_observation_names WHERE number=substring(p_ref FROM 2)::bigint;
 since:=(now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1);
 RETURN result||jsonb_build_object('publicBank',(
  WITH RECURSIVE ids AS (SELECT who AS id UNION ALL SELECT l.id FROM learners l JOIN ids i ON l.merged_into_id=i.id)
  SELECT jsonb_build_object('answers',coalesce(sum(d.answers),0),'lastAt',max(d.last_at),'observedSince',(SELECT started_at FROM public_bank_observation_epoch LIMIT 1))
  FROM public_bank_observation_days d WHERE d.learner_id IN(SELECT id FROM ids) AND d.day BETWEEN since AND (now() AT TIME ZONE 'Asia/Shanghai')::date
 ));
END $$;
REVOKE ALL ON FUNCTION console_user_activity_v1(text,integer,integer) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'record_activity_v3(uuid,text,boolean,boolean,bigint)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION record_public_bank_observation_v1(uuid,integer) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_user_activity_before_bank_v1(text,integer,integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_user_activity_v1(text,integer,integer) TO %I',r.rolname);
 END LOOP;
END $$;
