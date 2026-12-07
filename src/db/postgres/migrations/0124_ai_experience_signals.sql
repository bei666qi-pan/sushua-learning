CREATE TABLE ai_reply_ratings (
 id uuid PRIMARY KEY,
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 surface text NOT NULL CHECK (surface IN ('teacher.chat','tutor.explain','tutor.hint')),
 target_key text NOT NULL CHECK (char_length(target_key) BETWEEN 1 AND 128 AND target_key ~ '^[a-zA-Z0-9._:-]+$'),
 rating text NOT NULL CHECK (rating IN ('up','down')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (learner_id, surface, target_key)
);
CREATE INDEX ai_reply_ratings_time ON ai_reply_ratings(updated_at DESC, id DESC);
CREATE TABLE ai_experience_pulses (
 id uuid PRIMARY KEY,
 learner_id uuid NOT NULL UNIQUE REFERENCES learners(id) ON DELETE CASCADE,
 status text NOT NULL CHECK (status IN ('offered','useful','ok','not','skipped')),
 note text NOT NULL DEFAULT '' CHECK (length(note) <= 120),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_experience_pulses_time ON ai_experience_pulses(updated_at DESC, id DESC);
ALTER TABLE ai_reply_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_reply_ratings FORCE ROW LEVEL SECURITY;
CREATE POLICY rating_self_read ON ai_reply_ratings FOR SELECT USING (learner_id = app_current_learner_id());
CREATE POLICY rating_self_insert ON ai_reply_ratings FOR INSERT WITH CHECK (learner_id = app_current_learner_id());
CREATE POLICY rating_self_update ON ai_reply_ratings FOR UPDATE USING (learner_id = app_current_learner_id()) WITH CHECK (learner_id = app_current_learner_id());
ALTER TABLE ai_experience_pulses ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_experience_pulses FORCE ROW LEVEL SECURITY;
CREATE POLICY pulse_self_read ON ai_experience_pulses FOR SELECT USING (learner_id = app_current_learner_id());
CREATE POLICY pulse_self_insert ON ai_experience_pulses FOR INSERT WITH CHECK (learner_id = app_current_learner_id());
CREATE POLICY pulse_self_update ON ai_experience_pulses FOR UPDATE USING (learner_id = app_current_learner_id()) WITH CHECK (learner_id = app_current_learner_id());

CREATE FUNCTION submit_ai_rating_v1(p_id uuid, p_surface text, p_target text, p_value text) RETURNS uuid
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE who uuid := app_current_learner_id(); old ai_reply_ratings%ROWTYPE;
BEGIN
 IF who IS NULL THEN RAISE EXCEPTION 'rating_identity_required'; END IF;
 IF p_id IS NULL OR p_surface IS NULL OR p_target IS NULL OR p_value IS NULL
  OR p_surface NOT IN ('teacher.chat','tutor.explain','tutor.hint') OR p_value NOT IN ('up','down')
  OR p_target !~ '^[a-zA-Z0-9._:-]{1,128}$' THEN RAISE EXCEPTION 'rating_invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ai-rating:' || who::text, 0));
 SELECT * INTO old FROM ai_reply_ratings WHERE id = p_id;
 IF FOUND THEN
  IF old.surface <> p_surface OR old.target_key <> p_target THEN RAISE EXCEPTION 'rating_conflict'; END IF;
  UPDATE ai_reply_ratings SET rating = p_value, updated_at = now() WHERE id = p_id;
  RETURN p_id;
 END IF;
 SELECT * INTO old FROM ai_reply_ratings WHERE learner_id = who AND surface = p_surface AND target_key = p_target;
 IF FOUND THEN
  UPDATE ai_reply_ratings SET rating = p_value, updated_at = now() WHERE id = old.id;
  RETURN old.id;
 END IF;
 IF (SELECT count(*) FROM ai_reply_ratings WHERE learner_id = who AND created_at > now() - interval '1 hour') >= 40
 THEN RAISE EXCEPTION 'rating_rate_limited'; END IF;
 INSERT INTO ai_reply_ratings(id, learner_id, surface, target_key, rating) VALUES (p_id, who, p_surface, p_target, p_value);
 RETURN p_id;
END;
$$;

CREATE FUNCTION submit_ai_pulse_v1(p_id uuid, p_value text, p_note text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE who uuid := app_current_learner_id(); old ai_experience_pulses%ROWTYPE; trimmed text := btrim(coalesce(p_note, ''));
BEGIN
 IF who IS NULL THEN RAISE EXCEPTION 'pulse_identity_required'; END IF;
 IF p_id IS NULL OR p_value IS NULL OR p_value NOT IN ('offer','useful','ok','not','skipped') OR length(trimmed) > 120
 THEN RAISE EXCEPTION 'pulse_invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ai-pulse:' || who::text, 0));
 SELECT * INTO old FROM ai_experience_pulses WHERE learner_id = who;
 IF p_value = 'offer' THEN
  IF FOUND THEN RETURN jsonb_build_object('id', old.id, 'status', old.status, 'already', true); END IF;
  INSERT INTO ai_experience_pulses(id, learner_id, status, note) VALUES (p_id, who, 'offered', '');
  RETURN jsonb_build_object('id', p_id, 'status', 'offered', 'already', false);
 END IF;
 IF FOUND THEN
  IF old.status <> 'offered' THEN
   IF old.id = p_id AND old.status = p_value AND old.note = trimmed THEN
    RETURN jsonb_build_object('id', old.id, 'status', old.status, 'already', true);
   END IF;
   RAISE EXCEPTION 'pulse_conflict';
  END IF;
  UPDATE ai_experience_pulses SET status = p_value, note = trimmed, updated_at = now() WHERE learner_id = who;
  RETURN jsonb_build_object('id', old.id, 'status', p_value, 'already', false);
 END IF;
 INSERT INTO ai_experience_pulses(id, learner_id, status, note) VALUES (p_id, who, p_value, trimmed);
 RETURN jsonb_build_object('id', p_id, 'status', p_value, 'already', false);
END;
$$;

CREATE FUNCTION admin_experience_signals_v1(p_days integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE since timestamptz; today date := (now() AT TIME ZONE 'Asia/Shanghai')::date; output jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1, 7, 30) THEN RAISE EXCEPTION 'invalid_experience_range'; END IF;
 since := ((today - (p_days - 1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 SELECT jsonb_build_object(
  'from', since,
  'asOf', now(),
  'timeZone', 'Asia/Shanghai',
  'ratings', (
   SELECT jsonb_build_object(
    'up', count(*) FILTER (WHERE rating = 'up'),
    'down', count(*) FILTER (WHERE rating = 'down'),
    'total', count(*),
    'bySurface', coalesce((
     SELECT jsonb_agg(jsonb_build_object('surface', s.surface, 'up', s.up, 'down', s.down) ORDER BY s.surface)
     FROM (
      SELECT surface,
       count(*) FILTER (WHERE rating = 'up') AS up,
       count(*) FILTER (WHERE rating = 'down') AS down
      FROM ai_reply_ratings
      WHERE updated_at >= since AND updated_at <= now()
      GROUP BY surface
     ) s
    ), '[]'::jsonb)
   ) FROM ai_reply_ratings WHERE updated_at >= since AND updated_at <= now()
  ),
  'pulses', (
   SELECT jsonb_build_object(
    'offered', count(*) FILTER (WHERE status = 'offered'),
    'useful', count(*) FILTER (WHERE status = 'useful'),
    'ok', count(*) FILTER (WHERE status = 'ok'),
    'not', count(*) FILTER (WHERE status = 'not'),
    'skipped', count(*) FILTER (WHERE status = 'skipped'),
    'total', count(*)
   ) FROM ai_experience_pulses WHERE updated_at >= since AND updated_at <= now()
  ),
  'notes', coalesce((
   SELECT jsonb_agg(jsonb_build_object('value', n.status, 'note', n.note, 'createdAt', n.updated_at) ORDER BY n.updated_at DESC)
   FROM (
    SELECT status, note, updated_at FROM ai_experience_pulses
    WHERE note <> '' AND updated_at >= since AND updated_at <= now()
    ORDER BY updated_at DESC LIMIT 20
   ) n
  ), '[]'::jsonb)
 ) INTO output;
 RETURN output;
END;
$$;
REVOKE ALL ON FUNCTION admin_experience_signals_v1(integer) FROM PUBLIC;

ALTER FUNCTION console_read_v1(text, integer, integer, text, text, uuid) RENAME TO console_read_before_experience_v1;
CREATE FUNCTION console_read_v1(p_kind text, p_days integer, p_page integer, p_state text, p_type text, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE result jsonb;
BEGIN
 result := console_read_before_experience_v1(p_kind, p_days, p_page, p_state, p_type, p_id);
 IF p_kind IN ('overview', 'learning', 'feedback') THEN
  result := result || jsonb_build_object('experience', admin_experience_signals_v1(least(p_days, 30)));
 END IF;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION console_read_v1(text, integer, integer, text, text, uuid) FROM PUBLIC;

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles
  WHERE NOT rolsuper AND has_table_privilege(rolname, 'user_feedback', 'INSERT')
 LOOP
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON ai_reply_ratings, ai_experience_pulses TO %I', r.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION submit_ai_rating_v1(uuid,text,text,text), submit_ai_pulse_v1(uuid,text,text) TO %I', r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles
  WHERE NOT rolsuper AND has_function_privilege(rolname, 'console_read_before_experience_v1(text,integer,integer,text,text,uuid)', 'EXECUTE')
 LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) TO %I', r.rolname);
 END LOOP;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sushua_console_read') THEN
  GRANT EXECUTE ON FUNCTION console_read_v1(text, integer, integer, text, text, uuid) TO sushua_console_read;
 END IF;
END $$;
