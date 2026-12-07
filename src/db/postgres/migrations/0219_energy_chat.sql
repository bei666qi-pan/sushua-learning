CREATE TABLE energy_chat_receipts(request_id uuid PRIMARY KEY REFERENCES energy_requests(id),input_hash text NOT NULL,reply text,lease_until timestamptz NOT NULL DEFAULT now()+interval '100 seconds',completed boolean NOT NULL DEFAULT false);
ALTER TABLE energy_chat_receipts ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_chat_receipts FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_chat_receipts FROM PUBLIC;
CREATE FUNCTION energy_chat_begin_v1(p_key text,p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE rid uuid;c energy_chat_receipts%ROWTYPE;BEGIN
 IF p_hash!~'^[a-f0-9]{64}$' OR length(p_key) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 rid:=energy_reserve_v1('chat:'||p_key,'chat',1);
 SELECT * INTO c FROM energy_chat_receipts WHERE request_id=rid FOR UPDATE;
 IF FOUND THEN
  IF c.input_hash<>p_hash THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF c.completed THEN RETURN jsonb_build_object('id',rid,'reply',c.reply);END IF;
  IF c.lease_until>now() THEN RAISE EXCEPTION 'energy_request_running';END IF;
  UPDATE energy_chat_receipts SET lease_until=now()+interval '100 seconds' WHERE request_id=rid;
 ELSE INSERT INTO energy_chat_receipts(request_id,input_hash) VALUES(rid,p_hash);END IF;
 RETURN jsonb_build_object('id',rid);
END $$;
CREATE FUNCTION energy_chat_finish_v1(p_request uuid,p_reply text,p_complete boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 IF length(p_reply)>2000 THEN RAISE EXCEPTION 'invalid_energy_reply';END IF;
 PERFORM energy_finish_v1(p_request,CASE WHEN length(trim(p_reply))>0 THEN 1 ELSE 0 END);
 IF NOT EXISTS(SELECT 1 FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id WHERE r.id=p_request AND a.learner_id=app_current_learner_id()) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 UPDATE energy_chat_receipts SET reply=p_reply,completed=p_complete,lease_until=now() WHERE request_id=p_request;
END $$;
REVOKE ALL ON FUNCTION energy_chat_begin_v1(text,text),energy_chat_finish_v1(uuid,text,boolean) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_v1(integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_chat_begin_v1(text,text),energy_chat_finish_v1(uuid,text,boolean) TO %I',r.rolname);END LOOP;END $$;
-- Interrupted chats refund after the lease expires, even if the browser never retries.
ALTER FUNCTION energy_read_v1(integer) RENAME TO energy_read_before_chat_v1;
CREATE FUNCTION energy_read_v1(p_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r record;BEGIN
 PERFORM assert_learner_access_v1(app_current_learner_id());
 FOR r IN SELECT e.id,e.delivered_quantity FROM energy_requests e JOIN energy_accounts a ON a.id=e.account_id JOIN energy_chat_receipts c ON c.request_id=e.id WHERE a.learner_id=app_current_learner_id() AND e.state='held' AND NOT c.completed AND c.lease_until<now() LOOP PERFORM energy_finish_v1(r.id,r.delivered_quantity,true);END LOOP;
 RETURN energy_read_before_chat_v1(p_page);
END $$;
REVOKE ALL ON FUNCTION energy_read_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_before_chat_v1(integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_read_v1(integer) TO %I',r.rolname);END LOOP;END $$;
