-- Aggregate-only privileged read. No application role receives execute here.
-- Uses recorded event time; late sync/deletion can revise historical cohorts.
CREATE FUNCTION admin_learning_retention_v1(p_from date,p_to date,p_as_of timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; today date;
BEGIN
  today:=(p_as_of AT TIME ZONE 'Asia/Shanghai')::date;
  IF p_from IS NULL OR p_to IS NULL OR p_as_of IS NULL OR NOT isfinite(p_as_of)
    OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<=p_from OR p_to-p_from>366 OR p_to>today+1 THEN
    RAISE EXCEPTION 'invalid_retention_range';
  END IF;
  -- Merge traversal is deferred until identity-history semantics are verified;
  -- refuse ambiguous double-counting instead of returning misleading metrics.
  IF EXISTS(SELECT 1 FROM learners WHERE merged_into_id IS NOT NULL) THEN
    RAISE EXCEPTION 'retention_identity_merge_pending';
  END IF;
  WITH events AS (
    SELECT a.learner_id,r.answered_at AS at FROM responses r
      JOIN attempts a ON a.id=r.attempt_id AND a.workspace_id=r.workspace_id
    UNION ALL
    SELECT learner_id,reviewed_at FROM review_logs
  ), days AS (
    SELECT DISTINCT learner_id,(at AT TIME ZONE 'Asia/Shanghai')::date AS day
    FROM events WHERE at<=p_as_of
  ), first_days AS (
    SELECT learner_id,min(day) AS first_day FROM days GROUP BY learner_id
  ), cohort_days AS (
    SELECT p_from+n AS day FROM generate_series(0,p_to-p_from-1) AS n
  ), counts AS (
    SELECT c.day,w.offset_day,count(f.learner_id) AS learners,
      count(d.learner_id) AS retained
    FROM cohort_days c CROSS JOIN (VALUES(1),(7),(30)) w(offset_day)
    LEFT JOIN first_days f ON f.first_day=c.day
    LEFT JOIN days d ON d.learner_id=f.learner_id AND d.day=c.day+w.offset_day
    GROUP BY c.day,w.offset_day
  ), cohorts AS (
    SELECT day,max(learners) AS learners,
      jsonb_agg(jsonb_build_object('day',offset_day,
        'state',CASE WHEN day+offset_day<today THEN 'observed' ELSE 'pending' END,
        'retained',CASE WHEN day+offset_day<today THEN retained ELSE NULL END,
        'rate',CASE WHEN day+offset_day<today AND learners>0 THEN retained::numeric/learners ELSE NULL END)
        ORDER BY offset_day) AS retention
    FROM counts GROUP BY day
  )
  SELECT jsonb_build_object('schemaVersion',1,'basis','first_recorded_learning_day','timeZone','Asia/Shanghai',
    'cohorts',jsonb_agg(jsonb_build_object('day',to_char(day,'YYYY-MM-DD'),'learners',learners,
      'smallSample',learners<20,'retention',retention) ORDER BY day)) INTO result FROM cohorts;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION admin_learning_retention_v1(date,date,timestamptz) FROM PUBLIC;
