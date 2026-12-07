ALTER FUNCTION energy_live_begin_v1(uuid,integer,text,integer) RENAME TO energy_live_begin_legacy_v1;
ALTER FUNCTION energy_live_finish_v1(uuid,integer) RENAME TO energy_live_finish_legacy_v1;
CREATE FUNCTION energy_live_begin_v1(p_session uuid,p_sequence integer,p_hash text,p_duration integer) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c energy_live_receipts%ROWTYPE;data jsonb;rid uuid;totals jsonb;audio bigint;BEGIN
 IF p_sequence NOT BETWEEN 0 AND 7200 OR p_hash!~'^[a-f0-9]{64}$' OR p_duration NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 IF NOT EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=app_current_workspace_id() AND learner_id=app_current_learner_id() AND role IN('owner','editor')) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 IF EXISTS(SELECT 1 FROM energy_live_receipts l WHERE l.learner_id=app_current_learner_id() AND l.session_key=p_session AND NOT EXISTS(SELECT 1 FROM energy_usage_requests u WHERE u.request_id=l.request_id)) THEN RETURN energy_live_begin_legacy_v1(p_session,p_sequence,p_hash,p_duration);END IF;
 data:=energy_usage_open_v2('live:'||p_session::text,'audio',encode(sha256(convert_to(p_session::text,'UTF8')),'hex'),'{"inputChars":0,"outputChars":0,"audioMs":0,"images":0}');
 IF data IS NULL THEN RETURN energy_live_begin_legacy_v1(p_session,p_sequence,p_hash,p_duration);END IF;
 rid:=(data->>'id')::uuid;
 SELECT * INTO c FROM energy_live_receipts WHERE learner_id=app_current_learner_id() AND session_key=p_session AND sequence=p_sequence FOR UPDATE;
 IF FOUND THEN
  IF c.sha256<>p_hash OR c.workspace_id<>app_current_workspace_id() THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  -- The API reuses saved slices before admission; reaching this row again means
  -- a previously sent recognition has no safely published result.
  RAISE EXCEPTION 'energy_request_uncertain';
 END IF;
 totals:=energy_usage_balance_v2(rid)->'usage';
 IF NOT energy_usage_hold_v2(rid,totals||jsonb_build_object('audioMs',(totals->>'audioMs')::bigint+p_duration,'outputChars',(totals->>'outputChars')::bigint+2000)) THEN RAISE EXCEPTION 'energy_insufficient';END IF;
 INSERT INTO energy_live_receipts(learner_id,workspace_id,session_key,sequence,request_id,sha256,duration_ms) VALUES(app_current_learner_id(),app_current_workspace_id(),p_session,p_sequence,rid,p_hash,p_duration);
 RETURN rid;
END $$;
CREATE FUNCTION energy_live_finish_v1(p_session uuid,p_sequence integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c energy_live_receipts%ROWTYPE;s course_live_slices%ROWTYPE;BEGIN
 SELECT * INTO c FROM energy_live_receipts WHERE learner_id=app_current_learner_id() AND session_key=p_session AND sequence=p_sequence;
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_not_found';END IF;
 IF NOT EXISTS(SELECT 1 FROM energy_usage_requests WHERE request_id=c.request_id) THEN PERFORM energy_live_finish_legacy_v1(p_session,p_sequence);RETURN;END IF;
 SELECT * INTO s FROM course_live_slices WHERE learner_id=c.learner_id AND workspace_id=c.workspace_id AND session_key=p_session AND sequence=p_sequence;
 -- Unicode graphemes are supplied by the caller in a transaction-local setting.
 -- Old compatibility clients' short transcript uses code points conservatively
 -- only when that trusted adapter value is unavailable.
 PERFORM energy_usage_record_v2(c.request_id,CASE WHEN s.text_content<>'' THEN jsonb_build_array(jsonb_build_object('id','live:'||p_sequence||':audio','dimension','audioMs','quantity',c.duration_ms),jsonb_build_object('id','live:'||p_sequence||':text','dimension','outputChars','quantity',coalesce(nullif(current_setting('app.energy_output_chars',true),'')::bigint,length(s.text_content)))) ELSE '[]'::jsonb END,s.text_content IS NOT NULL AND s.text_content<>'',true);
 UPDATE energy_live_receipts SET state=CASE WHEN s.text_content IS NOT NULL THEN 'done' ELSE 'failed' END,lease_until=now() WHERE learner_id=c.learner_id AND session_key=p_session AND sequence=p_sequence;
END $$;
REVOKE ALL ON FUNCTION energy_live_begin_v1(uuid,integer,text,integer),energy_live_finish_v1(uuid,integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_live_begin_legacy_v1(uuid,integer,text,integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_live_begin_v1(uuid,integer,text,integer),energy_live_finish_v1(uuid,integer) TO %I',r.rolname);END LOOP;END $$;
