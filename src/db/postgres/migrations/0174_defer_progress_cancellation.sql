-- Progress is not the cancellation settlement boundary. Keep the request pending
-- so the worker can finish paid-call audit finalizers before terminalizing it.
DO $$
DECLARE definition text; needle text := 'IF v_job.state = ''cancel_requested'' THEN';
BEGIN
 SELECT pg_get_functiondef('transition_job_v2(uuid,integer,text,jsonb,jsonb,text,timestamptz)'::regprocedure) INTO definition;
 IF position(needle IN definition)=0 THEN
   RAISE EXCEPTION 'transition_job_cancellation_patch_target_missing';
 END IF;
 definition:=replace(definition,needle,
   'IF v_job.state = ''cancel_requested'' AND p_event = ''progress'' THEN RETURN to_jsonb(v_job); END IF; '||needle);
 EXECUTE definition;
END $$;
