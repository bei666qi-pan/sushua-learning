-- A lease acquisition is not a failed attempt. Keep attempt monotonic for fencing.
ALTER TABLE jobs ADD COLUMN failure_count integer NOT NULL DEFAULT 0 CHECK(failure_count>=0);
UPDATE jobs SET failure_count=greatest(0,attempt-CASE WHEN state IN('queued','failed','dead_lettered') THEN 0 ELSE 1 END);
CREATE OR REPLACE FUNCTION claim_job_v2(p_job_id uuid, p_lease_seconds integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job jobs%ROWTYPE;
  v_status text;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 3600 THEN
    RAISE EXCEPTION 'invalid_job_lease' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_job FROM jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_job.state = 'cancel_requested' THEN
    UPDATE jobs SET state = 'cancelled', timeout_at = NULL,
      finished_at = v_now, updated_at = v_now
    WHERE id = p_job_id RETURNING * INTO v_job;
    v_status := 'ignored';
  ELSIF v_job.state IN ('succeeded', 'partially_succeeded', 'failed', 'dead_lettered', 'cancelled') THEN
    v_status := 'ignored';
  ELSIF v_job.state = 'queued' AND v_job.run_after > v_now THEN
    v_status := 'not_due';
  ELSIF v_job.state = 'running' AND v_job.timeout_at IS NOT NULL AND v_job.timeout_at > v_now THEN
    v_status := 'busy';
  ELSIF v_job.state IN ('queued', 'running') THEN
    IF v_job.state='running' THEN
      UPDATE jobs SET failure_count=failure_count+1 WHERE id=p_job_id RETURNING * INTO v_job;
    END IF;
    IF v_job.failure_count >= v_job.max_attempts THEN
      UPDATE jobs SET state = 'dead_lettered', timeout_at = NULL,
        error_code = 'job_lease_exhausted', finished_at = v_now, updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
      v_status := 'ignored';
    ELSE
      UPDATE jobs SET state = 'running', attempt = attempt + 1,
        started_at = COALESCE(started_at, v_now),
        timeout_at = v_now + make_interval(secs => p_lease_seconds),
        progress = jsonb_set(
          jsonb_set(progress, '{phase}', to_jsonb('running'::text), true),
          '{updatedAt}', to_jsonb(v_now), true
        ),
        error_code = NULL, updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
      v_status := 'claimed';
    END IF;
  ELSE
    RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001';
  END IF;
  RETURN jsonb_build_object('status', v_status, 'job', to_jsonb(v_job));
END;
$$;

REVOKE ALL ON FUNCTION claim_job_v2(uuid, integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION transition_job_v2(
  p_job_id uuid,
  p_expected_attempt integer,
  p_event text,
  p_progress jsonb,
  p_checkpoint jsonb,
  p_error_code text,
  p_run_after timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job jobs%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_progress jsonb;
BEGIN
  SELECT * INTO v_job FROM jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'job_not_found' USING ERRCODE = 'P0001'; END IF;
  IF p_expected_attempt IS NULL OR v_job.attempt <> p_expected_attempt THEN
    RAISE EXCEPTION 'stale_job_attempt' USING ERRCODE = 'P0001';
  END IF;
  IF v_job.state = 'cancel_requested' THEN
    UPDATE jobs SET state = 'cancelled', timeout_at = NULL,
      finished_at = v_now, updated_at = v_now
    WHERE id = p_job_id RETURNING * INTO v_job;
    RETURN to_jsonb(v_job);
  END IF;
  IF v_job.state = 'running' AND (v_job.timeout_at IS NULL OR v_job.timeout_at <= v_now) THEN
    RAISE EXCEPTION 'job_lease_expired' USING ERRCODE = 'P0001';
  END IF;

  CASE p_event
    WHEN 'progress' THEN
      IF v_job.state <> 'running' THEN RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001'; END IF;
      IF p_progress IS NULL OR jsonb_typeof(p_progress) <> 'object'
        OR octet_length(p_progress::text) > 4096
        OR p_progress - ARRAY['phase', 'percent', 'current', 'total', 'messageCode', 'updatedAt'] <> '{}'::jsonb
        OR NOT p_progress ? 'phase' OR NOT p_progress ? 'percent'
        OR jsonb_typeof(p_progress->'phase') <> 'string'
        OR jsonb_typeof(p_progress->'percent') <> 'number'
        OR (p_progress->>'percent')::numeric NOT BETWEEN 0 AND 100 THEN
        RAISE EXCEPTION 'invalid_job_progress' USING ERRCODE = 'P0001';
      END IF;
      IF p_progress ? 'current' AND (jsonb_typeof(p_progress->'current') <> 'number'
        OR (p_progress->>'current')::numeric < 0
        OR (p_progress->>'current')::numeric <> trunc((p_progress->>'current')::numeric)) THEN
        RAISE EXCEPTION 'invalid_job_progress' USING ERRCODE = 'P0001';
      END IF;
      IF p_progress ? 'total' AND (jsonb_typeof(p_progress->'total') <> 'number'
        OR (p_progress->>'total')::numeric < 0
        OR (p_progress->>'total')::numeric <> trunc((p_progress->>'total')::numeric)) THEN
        RAISE EXCEPTION 'invalid_job_progress' USING ERRCODE = 'P0001';
      END IF;
      IF p_progress ? 'messageCode' AND jsonb_typeof(p_progress->'messageCode') <> 'string' THEN
        RAISE EXCEPTION 'invalid_job_progress' USING ERRCODE = 'P0001';
      END IF;
      v_progress := jsonb_set(p_progress, '{updatedAt}', to_jsonb(v_now), true);
      UPDATE jobs SET progress = v_progress,
        checkpoint = COALESCE(p_checkpoint, checkpoint), updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
    WHEN 'defer' THEN
      IF v_job.state <> 'running' OR p_run_after IS NULL OR p_run_after<=v_now OR p_run_after>v_now+interval '1 hour' THEN RAISE EXCEPTION 'invalid_job_defer'; END IF;
      UPDATE jobs SET state='queued',timeout_at=NULL,run_after=p_run_after,error_code=NULL,
        progress=jsonb_set(jsonb_set(progress,'{messageCode}',to_jsonb(p_error_code),true),'{updatedAt}',to_jsonb(v_now),true),updated_at=v_now
      WHERE id=p_job_id RETURNING * INTO v_job;
    WHEN 'retry' THEN
      IF v_job.state <> 'running' THEN RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001'; END IF;
      IF v_job.failure_count+1 >= v_job.max_attempts THEN RAISE EXCEPTION 'job_attempts_exhausted' USING ERRCODE = 'P0001'; END IF;
      UPDATE jobs SET state = 'queued', timeout_at = NULL, failure_count=failure_count+1,
        error_code = left(NULLIF(p_error_code, ''), 120),
        run_after = COALESCE(p_run_after, v_now), updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
    WHEN 'succeed' THEN
      IF v_job.state <> 'running' THEN RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001'; END IF;
      UPDATE jobs SET state = 'succeeded', timeout_at = NULL,
        checkpoint = COALESCE(p_checkpoint, checkpoint), finished_at = v_now, updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
    WHEN 'partial_succeed' THEN
      IF v_job.state <> 'running' THEN RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001'; END IF;
      UPDATE jobs SET state = 'partially_succeeded', timeout_at = NULL,
        checkpoint = COALESCE(p_checkpoint, checkpoint),
        error_code = left(NULLIF(p_error_code, ''), 120), finished_at = v_now, updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
    WHEN 'fail' THEN
      IF v_job.state <> 'running' THEN RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001'; END IF;
      UPDATE jobs SET state = 'failed', timeout_at = NULL, failure_count=failure_count+1,
        error_code = left(NULLIF(p_error_code, ''), 120), finished_at = v_now, updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
    WHEN 'dead_letter' THEN
      IF v_job.state <> 'running' THEN RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001'; END IF;
      UPDATE jobs SET state = 'dead_lettered', timeout_at = NULL, failure_count=failure_count+1,
        error_code = left(NULLIF(p_error_code, ''), 120), finished_at = v_now, updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
    WHEN 'cancel' THEN
      IF v_job.state <> 'cancel_requested' THEN RAISE EXCEPTION 'invalid_job_transition' USING ERRCODE = 'P0001'; END IF;
      UPDATE jobs SET state = 'cancelled', timeout_at = NULL,
        finished_at = v_now, updated_at = v_now
      WHERE id = p_job_id RETURNING * INTO v_job;
    ELSE
      RAISE EXCEPTION 'invalid_job_event' USING ERRCODE = 'P0001';
  END CASE;
  RETURN to_jsonb(v_job);
END;
$$;

REVOKE ALL ON FUNCTION transition_job_v2(uuid, integer, text, jsonb, jsonb, text, timestamptz) FROM PUBLIC;


-- Existing explicit recovery grants one more real failure, not one more lease.
DO $$ DECLARE f record;d text;BEGIN
 FOR f IN SELECT oid FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f'
 AND (prosrc LIKE '%max_attempts=greatest(max_attempts,attempt+1)%' OR prosrc LIKE '%max_attempts=least(10,greatest(max_attempts,attempt+1))%') LOOP
 d:=pg_get_functiondef(f.oid);
 d:=replace(d,'greatest(max_attempts,attempt+1)','greatest(max_attempts,least(10,failure_count+1))');
 EXECUTE d;
 END LOOP;
END $$;

ALTER TABLE document_parse_usage DROP CONSTRAINT document_parse_usage_job_attempt_check;
ALTER TABLE document_parse_usage ADD CONSTRAINT document_parse_usage_job_attempt_check CHECK(job_attempt>=1);
DO $$ DECLARE f record;d text;BEGIN
 FOR f IN SELECT oid FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f'
 AND proname LIKE '%document_parse%' AND prosrc LIKE '%p_attempt NOT BETWEEN 1 AND 10%' LOOP
 d:=pg_get_functiondef(f.oid);d:=replace(d,'p_attempt NOT BETWEEN 1 AND 10','p_attempt < 1');EXECUTE d;
 END LOOP;
END $$;
