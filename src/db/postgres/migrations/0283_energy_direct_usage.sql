-- A sent step without a saved response stays uncertain, including after lease expiry.
ALTER TABLE energy_direct_receipts ADD COLUMN steps jsonb NOT NULL DEFAULT '{}';
CREATE FUNCTION energy_direct_begin_v2(p_key text,p_hash text,p_kind text,p_quantity bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE data jsonb;rid uuid;c energy_direct_receipts%ROWTYPE;revision integer;BEGIN
 PERFORM energy_ensure_v1(app_current_learner_id());
 SELECT a.data_revision INTO revision FROM energy_accounts a WHERE a.learner_id=app_current_learner_id() FOR UPDATE;
 IF EXISTS(SELECT 1 FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id WHERE a.learner_id=app_current_learner_id() AND r.request_key=p_key||':'||revision::text) THEN RETURN energy_direct_begin_v1(p_key,p_hash,p_kind,p_quantity);END IF;
 data:=energy_usage_open_v2(p_key,p_kind,p_hash,'{"inputChars":0,"outputChars":0,"audioMs":0,"images":0}');
 IF data IS NULL THEN RETURN energy_direct_begin_v1(p_key,p_hash,p_kind,p_quantity);END IF;
 rid:=(data->>'id')::uuid;
 SELECT * INTO c FROM energy_direct_receipts WHERE request_id=rid FOR UPDATE;
 IF FOUND THEN
  IF c.input_hash<>p_hash THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF c.state='done' THEN RETURN data||jsonb_build_object('usage',true,'result',c.result);END IF;
  IF c.state='running' AND c.lease_until>now() THEN RAISE EXCEPTION 'energy_request_running';END IF;
  IF EXISTS(SELECT 1 FROM jsonb_each(c.steps) e WHERE e.value->>'state'='sent') THEN RAISE EXCEPTION 'energy_request_uncertain';END IF;
  UPDATE energy_direct_receipts SET state='running',lease_until=now()+interval '180 seconds' WHERE request_id=rid;
 ELSE INSERT INTO energy_direct_receipts(request_id,input_hash) VALUES(rid,p_hash);END IF;
 RETURN data||jsonb_build_object('usage',true);
END $$;
CREATE FUNCTION energy_direct_step_v2(p_request uuid,p_step integer,p_result text,p_received boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE step jsonb;c energy_direct_receipts%ROWTYPE;BEGIN
 IF p_step NOT BETWEEN 0 AND 200 OR length(p_result)>2000000 THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 IF NOT EXISTS(SELECT 1 FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id JOIN energy_usage_requests u ON u.request_id=r.id WHERE r.id=p_request AND a.learner_id=app_current_learner_id()) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 SELECT * INTO STRICT c FROM energy_direct_receipts WHERE request_id=p_request FOR UPDATE;step:=c.steps->p_step::text;
 IF p_received AND step->>'state'='received' AND step->'result' IS DISTINCT FROM to_jsonb(p_result) THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
 IF NOT p_received AND step->>'state'='received' THEN RETURN jsonb_build_object('received',true,'result',step->'result');END IF;
 IF NOT p_received AND step->>'state'='sent' THEN RAISE EXCEPTION 'energy_request_uncertain';END IF;
 UPDATE energy_direct_receipts SET steps=jsonb_set(steps,ARRAY[p_step::text],jsonb_build_object('state',CASE WHEN p_received THEN 'received' ELSE 'sent' END,'result',p_result)),lease_until=now()+interval '180 seconds' WHERE request_id=p_request;
 RETURN jsonb_build_object('received',false);
END $$;
CREATE FUNCTION energy_direct_finish_v2(p_request uuid,p_result text,p_success boolean,p_input bigint,p_output bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM energy_usage_record_v2(p_request,CASE WHEN p_success THEN jsonb_build_array(jsonb_build_object('id','direct:input','dimension','inputChars','quantity',p_input),jsonb_build_object('id','direct:output','dimension','outputChars','quantity',p_output)) ELSE '[]'::jsonb END,p_success,true);
 UPDATE energy_direct_receipts SET state=CASE WHEN p_success THEN 'done' ELSE 'failed' END,result=CASE WHEN p_success THEN p_result ELSE result END,lease_until=now() WHERE request_id=p_request AND state<>'done';
END $$;
REVOKE ALL ON FUNCTION energy_direct_begin_v2(text,text,text,bigint),energy_direct_step_v2(uuid,integer,text,boolean),energy_direct_finish_v2(uuid,text,boolean,bigint,bigint) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_direct_begin_v1(text,text,text,bigint)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_direct_begin_v2(text,text,text,bigint),energy_direct_step_v2(uuid,integer,text,boolean),energy_direct_finish_v2(uuid,text,boolean,bigint,bigint) TO %I',r.rolname);END LOOP;END $$;
