-- Store only the first observed source category, never complete referring URLs.
CREATE TABLE learner_visit_sources (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 source text NOT NULL CHECK(source IN ('zhihu','wechat','baidu','google','bing','bilibili','xiaohongshu','douyin','weibo','direct_unknown','other')),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE learner_visit_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_visit_sources FORCE ROW LEVEL SECURITY;
REVOKE ALL ON learner_visit_sources FROM PUBLIC;
CREATE FUNCTION record_visit_source_v1(p_source text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF app_current_learner_id() IS NULL OR NOT EXISTS(SELECT 1 FROM learners WHERE id=app_current_learner_id()) THEN RAISE EXCEPTION 'activity_identity_required'; END IF;
 IF p_source IS NULL OR p_source NOT IN ('zhihu','wechat','baidu','google','bing','bilibili','xiaohongshu','douyin','weibo','direct_unknown','other') THEN RAISE EXCEPTION 'invalid_visit_source'; END IF;
 INSERT INTO learner_visit_sources(learner_id,source) VALUES(app_current_learner_id(),p_source) ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION record_visit_source_v1(text) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'learner_presence','INSERT') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION record_visit_source_v1(text) TO %I',r.rolname);
 END LOOP;
END $$;
CREATE INDEX jobs_learner_parse_requested ON jobs(learner_id,requested_at,resource_id) WHERE type='document.parse' AND state IN ('succeeded','partially_succeeded');
CREATE FUNCTION admin_user_usage_v1(p_learner uuid,p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1,7,30) THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 RETURN jsonb_build_object(
  'aiCalls',(SELECT count(*) FROM ai_budget_reservations WHERE learner_id=p_learner AND state='settled' AND created_at>=since),
  'parsedDocuments',(SELECT count(DISTINCT resource_id) FROM jobs WHERE learner_id=p_learner AND type='document.parse' AND state IN ('succeeded','partially_succeeded') AND requested_at>=since),
  'answers',(SELECT count(*) FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id=p_learner AND r.answered_at>=since),
  'answerSeconds',(SELECT sum(r.duration_ms)::numeric/1000 FROM responses r JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id WHERE a.learner_id=p_learner AND r.answered_at>=since),
  'source',(SELECT source FROM learner_visit_sources WHERE learner_id=p_learner),
  'sourceRecordedAt',(SELECT recorded_at FROM learner_visit_sources WHERE learner_id=p_learner),
  'days',p_days,'durationBasis','submitted_answer_elapsed','aiBasis','settled_provider_calls');
END $$;
REVOKE ALL ON FUNCTION admin_user_usage_v1(uuid,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION admin_presence_v1(p_state text, p_page integer, p_learner text, p_days integer)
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
      CASE WHEN l.user_id IS NOT NULL THEN 'registered' ELSE 'guest' END AS kind,
      admin_user_usage_v1(l.id,p_days) AS usage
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
     CASE WHEN l.user_id IS NOT NULL THEN 'registered' ELSE 'guest' END AS kind,
      admin_user_usage_v1(l.id,p_days) AS usage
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
