-- Privileged presence roster and stay duration. Opaque refs only; no email or full learner id.
CREATE FUNCTION admin_presence_v1(p_state text, p_page integer, p_learner text, p_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE at timestamptz := now(); today date; since date; who uuid; win interval; off integer; output jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1, 7, 30) THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 IF p_page IS NULL OR p_page < 1 OR p_page > 5000 THEN RAISE EXCEPTION 'invalid_presence_page'; END IF;
 IF p_state IS NULL OR p_state NOT IN ('', 'online', 'recent', 'lookup') THEN RAISE EXCEPTION 'invalid_presence_state'; END IF;
 today := (at AT TIME ZONE 'Asia/Shanghai')::date;
 since := today - (p_days - 1);
 off := (p_page - 1) * 20;
 IF p_state IN ('', 'online') THEN p_state := 'online'; win := interval '45 seconds';
 ELSIF p_state = 'recent' THEN win := interval '24 hours';
 END IF;
 IF p_state = 'lookup' THEN
  BEGIN who := p_learner::uuid; EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'invalid_presence_lookup'; END;
  IF who IS NULL THEN RAISE EXCEPTION 'invalid_presence_lookup'; END IF;
  SELECT jsonb_build_object(
   'asOf', at, 'state', 'lookup', 'found', EXISTS(SELECT 1 FROM learners WHERE id = who),
   'onlineWindowSeconds', 45, 'basis', 'visible_recently_interacted_heartbeat', 'timeZone', 'Asia/Shanghai',
   'online', (SELECT count(*) FROM learner_presence WHERE learner_id = who AND last_seen_at >= at - interval '45 seconds'),
   'items', coalesce((
    SELECT jsonb_agg(to_jsonb(x)) FROM (
     SELECT right(replace(l.id::text, '-', ''), 8) AS ref,
      (p.last_seen_at IS NOT NULL AND p.last_seen_at >= at - interval '45 seconds') AS online,
      p.last_seen_at AS "lastSeenAt",
      (SELECT a.active_seconds FROM learner_activity_days a WHERE a.learner_id = l.id AND a.day = today) AS "activeSecondsToday",
      (SELECT sum(a.active_seconds) FROM learner_activity_days a WHERE a.learner_id = l.id AND a.day BETWEEN since AND today) AS "activeSecondsRange",
      CASE WHEN l.user_id IS NOT NULL THEN 'registered' ELSE 'guest' END AS kind
     FROM learners l LEFT JOIN learner_presence p ON p.learner_id = l.id WHERE l.id = who
    ) x
   ), '[]'::jsonb)
  ) INTO output;
  RETURN output;
 END IF;
 SELECT jsonb_build_object(
  'asOf', at, 'state', p_state, 'found', NULL, 'page', p_page, 'pageSize', 20,
  'onlineWindowSeconds', 45, 'basis', 'visible_recently_interacted_heartbeat', 'timeZone', 'Asia/Shanghai',
  'online', (SELECT count(*) FROM learner_presence WHERE last_seen_at >= at - interval '45 seconds'),
  'recent', (SELECT count(*) FROM learner_presence WHERE last_seen_at >= at - interval '24 hours'),
  'hasMore', EXISTS(
   SELECT 1 FROM learner_presence p WHERE p.last_seen_at >= at - win OFFSET off + 20 LIMIT 1
  ),
  'items', coalesce((
   SELECT jsonb_agg(to_jsonb(x)) FROM (
    SELECT right(replace(l.id::text, '-', ''), 8) AS ref,
     (p.last_seen_at >= at - interval '45 seconds') AS online,
     p.last_seen_at AS "lastSeenAt",
     (SELECT a.active_seconds FROM learner_activity_days a WHERE a.learner_id = l.id AND a.day = today) AS "activeSecondsToday",
     (SELECT sum(a.active_seconds) FROM learner_activity_days a WHERE a.learner_id = l.id AND a.day BETWEEN since AND today) AS "activeSecondsRange",
     CASE WHEN l.user_id IS NOT NULL THEN 'registered' ELSE 'guest' END AS kind
    FROM learner_presence p JOIN learners l ON l.id = p.learner_id
    WHERE p.last_seen_at >= at - win
    ORDER BY p.last_seen_at DESC, l.id DESC
    LIMIT 20 OFFSET off
   ) x
  ), '[]'::jsonb)
 ) INTO output;
 RETURN output;
END;
$$;
REVOKE ALL ON FUNCTION admin_presence_v1(text, integer, text, integer) FROM PUBLIC;

CREATE FUNCTION admin_learning_stay_v1(p_days integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE as_of timestamptz := now(); today date; since date; invalid_identity boolean; output jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1, 7, 30) THEN RAISE EXCEPTION 'invalid_stay_range'; END IF;
 today := (as_of AT TIME ZONE 'Asia/Shanghai')::date;
 since := today - (p_days - 1);
 WITH RECURSIVE identities(id, canonical_id) AS (
  SELECT id, id FROM learners WHERE merged_into_id IS NULL
  UNION ALL SELECT l.id, i.canonical_id FROM learners l JOIN identities i ON l.merged_into_id = i.id
 )
 SELECT count(*) <> (SELECT count(*) FROM learners) INTO invalid_identity FROM identities;
 IF invalid_identity THEN RAISE EXCEPTION 'retention_identity_cycle'; END IF;
 WITH RECURSIVE identities(id, canonical_id) AS (
  SELECT id, id FROM learners WHERE merged_into_id IS NULL
  UNION ALL SELECT l.id, i.canonical_id FROM learners l JOIN identities i ON l.merged_into_id = i.id
 ), events AS (
  SELECT i.canonical_id AS learner_id, e.at FROM (
   SELECT a.learner_id, r.answered_at AS at FROM responses r JOIN attempts a ON a.id = r.attempt_id AND a.workspace_id = r.workspace_id
   UNION ALL SELECT learner_id, reviewed_at FROM review_logs
  ) e JOIN identities i ON i.id = e.learner_id WHERE e.at <= as_of
 ), first_days AS (
  SELECT learner_id, min((at AT TIME ZONE 'Asia/Shanghai')::date) AS first_day FROM events GROUP BY learner_id
 ), sums AS (
  SELECT learner_id, sum(active_seconds) AS seconds FROM learner_activity_days
  WHERE day BETWEEN since AND today GROUP BY learner_id
 ), days AS (
  SELECT d::date AS day FROM generate_series(since, today, interval '1 day') d
 ), buckets(key, lo, hi, sort) AS (
  VALUES ('under_1m', 0::numeric, 60::numeric, 1), ('1_to_5m', 60::numeric, 300::numeric, 2),
         ('5_to_15m', 300::numeric, 900::numeric, 3), ('15_to_60m', 900::numeric, 3600::numeric, 4),
         ('over_60m', 3600::numeric, NULL, 5)
 )
 SELECT jsonb_build_object(
  'schemaVersion', 1,
  'basis', 'heartbeat_active_seconds',
  'timeZone', 'Asia/Shanghai',
  'onlineWindowSeconds', 45,
  'from', (since::timestamp AT TIME ZONE 'Asia/Shanghai'),
  'asOf', as_of,
  'online', (SELECT count(*) FROM learner_presence WHERE last_seen_at >= as_of - interval '45 seconds'),
  'activeUsers', (SELECT count(*) FROM sums),
  'totalActiveSeconds', coalesce((SELECT sum(seconds) FROM sums), 0),
  'averageActiveSeconds', (SELECT avg(seconds) FROM sums),
  'medianActiveSeconds', (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FROM sums),
  'byDay', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
    'day', to_char(d.day, 'YYYY-MM-DD'),
    'learners', (SELECT count(*) FROM learner_activity_days a WHERE a.day = d.day),
    'totalActiveSeconds', coalesce((SELECT sum(a.active_seconds) FROM learner_activity_days a WHERE a.day = d.day), 0),
    'averageActiveSeconds', (SELECT avg(a.active_seconds) FROM learner_activity_days a WHERE a.day = d.day)
   ) ORDER BY d.day) FROM days d
  ), '[]'::jsonb),
  'buckets', coalesce((
   SELECT jsonb_agg(jsonb_build_object('key', b.key, 'learners', (
    SELECT count(*) FROM sums s WHERE s.seconds >= b.lo AND (b.hi IS NULL OR s.seconds < b.hi)
   )) ORDER BY b.sort) FROM buckets b
  ), '[]'::jsonb),
  'returnedStay', coalesce((
   SELECT jsonb_agg(jsonb_build_object(
    'day', w.offset_day,
    'state', CASE WHEN EXISTS (SELECT 1 FROM first_days f WHERE f.first_day + w.offset_day < today) THEN 'observed' ELSE 'pending' END,
    'learners', CASE WHEN EXISTS (SELECT 1 FROM first_days f WHERE f.first_day + w.offset_day < today)
     THEN (SELECT count(*) FROM first_days f JOIN learner_activity_days a ON a.learner_id = f.learner_id AND a.day = f.first_day + w.offset_day
           WHERE f.first_day + w.offset_day < today) ELSE NULL END,
    'averageActiveSeconds', CASE WHEN EXISTS (SELECT 1 FROM first_days f WHERE f.first_day + w.offset_day < today)
     THEN (SELECT avg(a.active_seconds) FROM first_days f JOIN learner_activity_days a ON a.learner_id = f.learner_id AND a.day = f.first_day + w.offset_day
           WHERE f.first_day + w.offset_day < today) ELSE NULL END
   ) ORDER BY w.offset_day) FROM (VALUES (1), (7), (30)) w(offset_day)
  ), '[]'::jsonb)
 ) INTO output;
 RETURN output;
END;
$$;
REVOKE ALL ON FUNCTION admin_learning_stay_v1(integer) FROM PUBLIC;

ALTER FUNCTION console_read_v1(text, integer, integer, text, text, uuid) RENAME TO console_read_before_observability_v1;
CREATE FUNCTION console_read_v1(p_kind text, p_days integer, p_page integer, p_state text, p_type text, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1, 7, 30, 90) OR p_page IS NULL OR p_page NOT BETWEEN 1 AND 5000 THEN
  RAISE EXCEPTION 'invalid_console_range';
 END IF;
 IF p_kind = 'presence' THEN
  RETURN admin_presence_v1(p_state, p_page, p_type, least(p_days, 30));
 END IF;
 result := console_read_before_observability_v1(p_kind, p_days, p_page, p_state, p_type, p_id);
 IF p_kind IN ('overview', 'learning') THEN
  result := result || jsonb_build_object('stay', admin_learning_stay_v1(least(p_days, 30)));
 END IF;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION console_read_v1(text, integer, integer, text, text, uuid) FROM PUBLIC;

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles
  WHERE NOT rolsuper AND has_function_privilege(rolname, 'console_read_before_observability_v1(text,integer,integer,text,text,uuid)', 'EXECUTE')
 LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_read_v1(text,integer,integer,text,text,uuid) TO %I', r.rolname);
 END LOOP;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sushua_console_read') THEN
  GRANT EXECUTE ON FUNCTION console_read_v1(text, integer, integer, text, text, uuid) TO sushua_console_read;
 END IF;
END $$;
