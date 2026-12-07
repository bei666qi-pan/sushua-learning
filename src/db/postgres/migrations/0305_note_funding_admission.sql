-- Opening a durable note request must also work at zero balance. Its first paid
-- range is authorized later by the worker, before any model request is sent.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_work_begin_legacy_v1(text,uuid)'::regprocedure);
 definition:=replace(definition,'qty:=CASE WHEN kind=''chat'' OR c.input->>''mode''=''material-summary'' THEN 1 ELSE',
  'qty:=CASE WHEN kind=''chat'' THEN 1 WHEN c.input->>''mode''=''material-summary'' THEN 0 ELSE');
 EXECUTE definition;
END $$;
CREATE FUNCTION energy_hold_first_note_v1(p_note uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE data jsonb;r energy_requests%ROWTYPE;BEGIN
 IF NOT EXISTS(SELECT 1 FROM course_jobs WHERE id=p_note AND learner_id=app_current_learner_id() AND input->>'mode'='material-summary') THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 data:=energy_work_begin_v1('course',p_note);
 IF data IS NULL OR data->>'usageVersion'='2' THEN RETURN;END IF;
 SELECT * INTO STRICT r FROM energy_requests WHERE id=(data->>'requestId')::uuid;
 PERFORM energy_reserve_v1(r.request_key,r.kind,1,true);
END $$;
REVOKE ALL ON FUNCTION energy_hold_first_note_v1(uuid) FROM PUBLIC;
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_work_allow_v1(text,uuid,bigint)'::regprocedure);
 definition:=replace(definition,'PERFORM energy_work_begin_v1(''course'',note_id);','PERFORM energy_hold_first_note_v1(note_id);');
 EXECUTE definition;
END $$;
