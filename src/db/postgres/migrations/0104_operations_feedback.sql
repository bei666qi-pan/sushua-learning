CREATE TABLE learner_presence (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 last_seen_at timestamptz NOT NULL
);
CREATE TABLE learner_activity_days (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 day date NOT NULL, active_seconds numeric NOT NULL DEFAULT 0 CHECK(active_seconds>=0),
 PRIMARY KEY(learner_id,day)
);
CREATE TABLE user_feedback (
 id uuid PRIMARY KEY, learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 category text NOT NULL CHECK(category IN ('使用问题','功能建议','其他意见')),
 message text NOT NULL CHECK(length(btrim(message)) BETWEEN 5 AND 3000),
 contact text NOT NULL DEFAULT '' CHECK(length(contact)<=120),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_feedback_time ON user_feedback(created_at DESC,id DESC);
CREATE INDEX user_feedback_learner_time ON user_feedback(learner_id,created_at DESC);
CREATE INDEX learner_presence_last_seen ON learner_presence(last_seen_at DESC);
CREATE INDEX learner_activity_day ON learner_activity_days(day);
ALTER TABLE learner_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_presence FORCE ROW LEVEL SECURITY;
CREATE POLICY presence_self ON learner_presence USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
ALTER TABLE learner_activity_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_activity_days FORCE ROW LEVEL SECURITY;
CREATE POLICY activity_self ON learner_activity_days USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
ALTER TABLE user_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY feedback_self_read ON user_feedback FOR SELECT USING(learner_id=app_current_learner_id());
CREATE POLICY feedback_self_insert ON user_feedback FOR INSERT WITH CHECK(learner_id=app_current_learner_id());

CREATE FUNCTION record_activity_v1() RETURNS void LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); last_at timestamptz; seconds numeric:=0; at timestamptz:=clock_timestamp(); start_today timestamptz;
BEGIN
 IF who IS NULL THEN RAISE EXCEPTION 'activity_identity_required'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('activity:'||who::text,0));
 SELECT last_seen_at INTO last_at FROM learner_presence WHERE learner_id=who;
 -- No duration for first pulse, stale tabs or duplicate/concurrent pulses.
 IF last_at IS NOT NULL AND at-last_at<=interval '45 seconds' AND at>last_at THEN
   seconds:=extract(epoch FROM at-last_at);
 END IF;
 INSERT INTO learner_presence VALUES(who,at) ON CONFLICT(learner_id) DO UPDATE SET last_seen_at=EXCLUDED.last_seen_at;
 start_today:=date_trunc('day',at AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai';
 IF seconds>0 AND last_at<start_today THEN
   INSERT INTO learner_activity_days VALUES(who,(last_at AT TIME ZONE 'Asia/Shanghai')::date,extract(epoch FROM start_today-last_at))
    ON CONFLICT(learner_id,day) DO UPDATE SET active_seconds=learner_activity_days.active_seconds+EXCLUDED.active_seconds;
   seconds:=extract(epoch FROM at-start_today);
 END IF;
 INSERT INTO learner_activity_days VALUES(who,(at AT TIME ZONE 'Asia/Shanghai')::date,seconds)
  ON CONFLICT(learner_id,day) DO UPDATE SET active_seconds=learner_activity_days.active_seconds+EXCLUDED.active_seconds;
END; $$;

CREATE FUNCTION submit_feedback_v1(p_id uuid,p_category text,p_message text,p_contact text) RETURNS uuid
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); old user_feedback%ROWTYPE;
BEGIN
 IF who IS NULL THEN RAISE EXCEPTION 'feedback_identity_required'; END IF;
 IF p_id IS NULL OR p_category IS NULL OR p_message IS NULL OR p_contact IS NULL
  OR p_category NOT IN ('使用问题','功能建议','其他意见') OR length(btrim(p_message)) NOT BETWEEN 5 AND 3000 OR length(p_contact)>120
 THEN RAISE EXCEPTION 'feedback_invalid'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('feedback:'||who::text,0));
 SELECT * INTO old FROM user_feedback WHERE id=p_id;
 IF FOUND THEN
  IF old.category<>p_category OR old.message<>btrim(p_message) OR old.contact<>btrim(p_contact) THEN RAISE EXCEPTION 'feedback_conflict'; END IF;
  RETURN old.id;
 END IF;
 IF (SELECT count(*) FROM user_feedback WHERE learner_id=who AND created_at>now()-interval '1 hour')>=5
 THEN RAISE EXCEPTION 'feedback_rate_limited'; END IF;
 INSERT INTO user_feedback(id,learner_id,category,message,contact) VALUES(p_id,who,p_category,btrim(p_message),btrim(p_contact));
 RETURN p_id;
END; $$;

-- Privileged readers expose bounded aggregates/inbox only. Explicit admin grants required.
CREATE FUNCTION admin_operations_v1(p_days integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE output jsonb; at timestamptz:=now(); since timestamptz; today date;
BEGIN
 IF p_days IS NULL OR p_days NOT IN (1,7,30) THEN RAISE EXCEPTION 'invalid_operations_range'; END IF;
 today:=(at AT TIME ZONE 'Asia/Shanghai')::date;
 since:=((today-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 WITH kinds AS (SELECT unnest(enum_range(NULL::job_type)) AS type), summary AS (
  SELECT k.type,count(j.id) AS total,
   count(j.id) FILTER(WHERE j.state='succeeded') AS succeeded,
   count(j.id) FILTER(WHERE j.state IN ('failed','dead_lettered')) AS failed,
   count(j.id) FILTER(WHERE j.state IN ('queued','running','cancel_requested')) AS pending,
   count(j.id) FILTER(WHERE j.state='cancelled') AS cancelled,
   count(j.id) FILTER(WHERE j.state='partially_succeeded') AS partial
  FROM kinds k LEFT JOIN jobs j ON j.type=k.type AND j.requested_at>=since AND j.requested_at<=at GROUP BY k.type
 ), errors AS (
  SELECT type,CASE WHEN error_code ~ '^[a-z0-9_]{1,100}$' THEN error_code ELSE 'unknown_failure' END AS code,count(*) AS count
   FROM jobs WHERE requested_at>=since AND requested_at<=at AND state IN ('failed','dead_lettered') GROUP BY type,code
 )
 SELECT jsonb_build_object('asOf',at,'from',since,'days',p_days,'timeZone','Asia/Shanghai','jobs',
  jsonb_agg(jsonb_build_object('type',s.type,'total',total,'succeeded',succeeded,'failed',failed,'pending',pending,
   'cancelled',cancelled,'partial',partial,'successRate',CASE WHEN succeeded+failed+partial>0 THEN succeeded::numeric/(succeeded+failed+partial) ELSE NULL END,
   'failures',coalesce((SELECT jsonb_agg(jsonb_build_object('code',e.code,'count',e.count) ORDER BY e.count DESC) FROM errors e WHERE e.type=s.type),'[]'::jsonb)) ORDER BY s.type)) INTO output FROM summary s;
 output:=output||jsonb_build_object('activity',(
   SELECT jsonb_build_object('online',(SELECT count(*) FROM learner_presence WHERE last_seen_at>=at-interval '45 seconds'),
    'activeUsers',count(*),'averageActiveSeconds',avg(seconds),'totalActiveSeconds',coalesce(sum(seconds),0),
    'basis','visible_recently_interacted_heartbeat','onlineWindowSeconds',45)
   FROM (SELECT learner_id,sum(active_seconds) AS seconds FROM learner_activity_days WHERE day BETWEEN today-(p_days-1) AND today GROUP BY learner_id) a
  ));
 RETURN output;
END; $$;
REVOKE ALL ON FUNCTION admin_operations_v1(integer) FROM PUBLIC;
CREATE FUNCTION admin_feedback_v1(p_offset integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE output jsonb;
BEGIN
 IF p_offset IS NULL OR p_offset<0 OR p_offset>100000 THEN RAISE EXCEPTION 'invalid_feedback_page'; END IF;
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(f)),'[]'::jsonb),'offset',p_offset,
 'hasMore',EXISTS(SELECT 1 FROM user_feedback ORDER BY created_at DESC,id DESC OFFSET p_offset+20 LIMIT 1)) INTO output
 FROM (SELECT id,category,message,contact,created_at AS "createdAt" FROM user_feedback ORDER BY created_at DESC,id DESC OFFSET p_offset LIMIT 20) f;
 RETURN output;
END; $$;
REVOKE ALL ON FUNCTION admin_feedback_v1(integer) FROM PUBLIC;
