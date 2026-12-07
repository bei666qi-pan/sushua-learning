CREATE TABLE operational_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 task_id uuid NOT NULL, workspace_id uuid NOT NULL, surface text NOT NULL,
 state text NOT NULL, previous_state text, code text, attempt integer, saved_count integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX operational_events_time ON operational_events(created_at DESC);
CREATE INDEX operational_events_task ON operational_events(task_id,created_at);
ALTER TABLE operational_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE operational_events FORCE ROW LEVEL SECURITY;
-- Task transitions and recovery are recorded transactionally, including failures
-- that prevent the browser from polling. No source, answer, prompt or credential.
CREATE FUNCTION record_job_operational_event_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE saved integer:=0;
BEGIN
 IF TG_OP='UPDATE' AND NEW.state IS NOT DISTINCT FROM OLD.state AND NEW.error_code IS NOT DISTINCT FROM OLD.error_code AND NEW.attempt IS NOT DISTINCT FROM OLD.attempt THEN RETURN NEW; END IF;
 IF jsonb_typeof(NEW.checkpoint->'questionVersionIds')='array' THEN saved:=jsonb_array_length(NEW.checkpoint->'questionVersionIds'); END IF;
 INSERT INTO operational_events(task_id,workspace_id,surface,state,previous_state,code,attempt,saved_count)
 VALUES(NEW.id,NEW.workspace_id,NEW.type::text,NEW.state::text,CASE WHEN TG_OP='UPDATE' THEN OLD.state::text END,
 CASE WHEN NEW.error_code ~ '^[a-z][a-z0-9_.-]{0,119}$' THEN NEW.error_code WHEN NEW.state::text='queued' THEN 'ai_queued' END,NEW.attempt,saved);
 RETURN NEW;
END $$;
CREATE TRIGGER jobs_operational_events AFTER INSERT OR UPDATE OF state,error_code,attempt ON jobs FOR EACH ROW EXECUTE FUNCTION record_job_operational_event_v1();
CREATE FUNCTION record_learning_operational_event_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.state IS NOT DISTINCT FROM OLD.state AND NEW.error_code IS NOT DISTINCT FROM OLD.error_code THEN RETURN NEW; END IF;
 INSERT INTO operational_events(task_id,workspace_id,surface,state,previous_state,code,saved_count)
 VALUES(NEW.id,NEW.workspace_id,'learning.prepare',NEW.state,CASE WHEN TG_OP='UPDATE' THEN OLD.state END,
 CASE WHEN NEW.error_code ~ '^[a-z][a-z0-9_.-]{0,119}$' THEN NEW.error_code END,
 (SELECT count(DISTINCT q.id) FROM questions q JOIN question_sources s ON s.question_version_id=q.current_version_id WHERE q.workspace_id=NEW.workspace_id AND q.status='ready' AND s.document_version_id=NEW.document_version_id));
 RETURN NEW;
END $$;
CREATE TRIGGER learning_operational_events AFTER INSERT OR UPDATE OF state,error_code ON learning_preparations FOR EACH ROW EXECUTE FUNCTION record_learning_operational_event_v1();
REVOKE ALL ON FUNCTION record_job_operational_event_v1(),record_learning_operational_event_v1() FROM PUBLIC;
ALTER FUNCTION admin_operations_v1(integer) RENAME TO admin_operations_before_events_v1;
CREATE FUNCTION admin_operations_v1(p_days integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE report jsonb; events jsonb;
BEGIN
 report:=admin_operations_before_events_v1(p_days);
 SELECT coalesce(jsonb_agg(to_jsonb(e)),'[]') INTO events FROM (SELECT id,task_id AS "taskId",surface,state,previous_state AS "previousState",code,attempt,saved_count AS "savedCount",created_at AS "createdAt" FROM operational_events WHERE created_at>=(report->>'from')::timestamptz ORDER BY created_at DESC,id DESC LIMIT 200) e;
 RETURN report||jsonb_build_object('operationalEvents',events);
END $$;
REVOKE ALL ON FUNCTION admin_operations_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'admin_operations_before_events_v1(integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION admin_operations_v1(integer) TO %I',r.rolname);
 END LOOP;
END $$;
