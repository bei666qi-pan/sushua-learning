-- A delayed completion must never move the learner's evidence clock backwards.
-- Completion already holds the learner/workspace lock; preserve the state row lock.
CREATE FUNCTION guard_mastery_event_time_v1()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_last_evidence_at timestamptz;
BEGIN
  SELECT last_evidence_at INTO v_last_evidence_at FROM mastery_states
    WHERE workspace_id=NEW.workspace_id AND learner_id=NEW.learner_id
      AND concept_id=NEW.concept_id
    FOR UPDATE;
  IF NEW.occurred_at < v_last_evidence_at THEN
    RAISE EXCEPTION 'mastery_time_conflict' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_mastery_event_time_v1() FROM PUBLIC;
CREATE TRIGGER mastery_event_time_guard BEFORE INSERT ON mastery_events
  FOR EACH ROW EXECUTE FUNCTION guard_mastery_event_time_v1();
