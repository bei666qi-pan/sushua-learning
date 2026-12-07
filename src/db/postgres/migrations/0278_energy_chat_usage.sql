ALTER TABLE energy_chat_receipts ADD COLUMN input_chars bigint CHECK(input_chars BETWEEN 0 AND 86400000),
 ADD COLUMN dispatch_state text CHECK(dispatch_state IN('prepared','sent','received','uncertain'));
CREATE FUNCTION energy_chat_begin_v2(p_key text,p_hash text,p_input_chars bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;opened jsonb;rid uuid;c energy_chat_receipts%ROWTYPE;BEGIN
 IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 100 OR p_hash IS NULL OR p_hash!~'^[a-f0-9]{64}$' OR p_input_chars IS NULL OR p_input_chars NOT BETWEEN 0 AND 86400000 THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());
 IF EXISTS(SELECT 1 FROM energy_requests WHERE account_id=aid AND request_key='chat:'||p_key) THEN RETURN energy_chat_begin_v1(p_key,p_hash);END IF;
 opened:=energy_usage_open_v2('chat:'||p_key,'chat',p_hash,'{"inputChars":0,"outputChars":0,"audioMs":0,"images":0}');
 IF opened IS NULL THEN RETURN energy_chat_begin_v1(p_key,p_hash);END IF;
 rid:=(opened->>'id')::uuid;
 SELECT * INTO c FROM energy_chat_receipts WHERE request_id=rid FOR UPDATE;
 IF FOUND THEN
  IF c.input_hash<>p_hash OR c.input_chars<>p_input_chars THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF c.completed THEN RETURN jsonb_build_object('id',rid,'reply',c.reply,'usageVersion',2);END IF;
  IF c.dispatch_state='uncertain' OR c.dispatch_state='sent' AND c.lease_until<=now() THEN RAISE EXCEPTION 'energy_request_uncertain';END IF;
  IF c.lease_until>now() THEN RAISE EXCEPTION 'energy_request_running';END IF;
  UPDATE energy_chat_receipts SET lease_until=now()+interval '180 seconds' WHERE request_id=rid;
 ELSE
  INSERT INTO energy_chat_receipts(request_id,input_hash,input_chars,dispatch_state,lease_until) VALUES(rid,p_hash,p_input_chars,'prepared',now()+interval '180 seconds');
 END IF;
 RETURN jsonb_build_object('id',rid,'usageVersion',2);
END $$;
CREATE FUNCTION energy_chat_dispatch_v2(p_request uuid,p_send boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_send IS NULL OR NOT EXISTS(SELECT 1 FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id JOIN energy_usage_requests u ON u.request_id=r.id WHERE r.id=p_request AND a.learner_id=app_current_learner_id()) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 IF p_send THEN
  UPDATE energy_chat_receipts SET dispatch_state='sent' WHERE request_id=p_request AND dispatch_state='prepared';
  IF NOT FOUND THEN RAISE EXCEPTION 'energy_request_running';END IF;
 ELSE
  UPDATE energy_chat_receipts SET lease_until=now() WHERE request_id=p_request AND dispatch_state='prepared';
  IF FOUND THEN PERFORM energy_usage_record_v2(p_request,'[]',false,true);END IF;
 END IF;
END $$;
CREATE FUNCTION energy_chat_finish_v2(p_request uuid,p_reply text,p_chars bigint,p_complete boolean,p_context jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c energy_chat_receipts%ROWTYPE;aid uuid;events jsonb;BEGIN
 SELECT a.id INTO aid FROM energy_accounts a JOIN energy_requests r ON r.account_id=a.id JOIN energy_usage_requests u ON u.request_id=r.id WHERE r.id=p_request AND a.learner_id=app_current_learner_id();
 IF aid IS NULL THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 IF p_reply IS NULL OR length(p_reply)>48000 OR p_chars IS NULL OR p_chars NOT BETWEEN 0 AND 48000 OR p_complete IS NULL THEN RAISE EXCEPTION 'invalid_energy_reply';END IF;
 PERFORM 1 FROM energy_accounts WHERE id=aid FOR UPDATE;
 SELECT * INTO STRICT c FROM energy_chat_receipts WHERE request_id=p_request FOR UPDATE;
 IF c.completed THEN
  IF p_complete AND c.reply IS DISTINCT FROM p_reply THEN RAISE EXCEPTION 'energy_usage_conflict';END IF;
  RETURN;
 END IF;
 PERFORM teacher_chat_context_v1(p_request,p_context);
 UPDATE energy_chat_receipts SET reply=p_reply,completed=p_complete,dispatch_state=CASE WHEN p_complete THEN 'received' ELSE 'uncertain' END,lease_until=now() WHERE request_id=p_request;
 events:=jsonb_build_array(jsonb_build_object('id','chat:input','dimension','inputChars','quantity',c.input_chars),jsonb_build_object('id','chat:output','dimension','outputChars','quantity',p_chars));
 PERFORM energy_usage_record_v2(p_request,events,length(trim(p_reply))>0,true);
END $$;
REVOKE ALL ON FUNCTION energy_chat_begin_v2(text,text,bigint),energy_chat_dispatch_v2(uuid,boolean),energy_chat_finish_v2(uuid,text,bigint,boolean,jsonb) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_chat_begin_v1(text,text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_chat_begin_v2(text,text,bigint),energy_chat_dispatch_v2(uuid,boolean),energy_chat_finish_v2(uuid,text,bigint,boolean,jsonb),energy_usage_balance_v2(uuid),energy_usage_hold_v2(uuid,jsonb) TO %I',r.rolname);
 END LOOP;
END $$;
