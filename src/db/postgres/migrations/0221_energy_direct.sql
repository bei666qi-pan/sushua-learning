CREATE TABLE energy_direct_receipts(request_id uuid PRIMARY KEY REFERENCES energy_requests(id),input_hash text NOT NULL,state text NOT NULL DEFAULT 'running' CHECK(state IN('running','done','failed')),result text CHECK(length(result)<=2000000),lease_until timestamptz NOT NULL DEFAULT now()+interval '180 seconds');
ALTER TABLE energy_direct_receipts ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_direct_receipts FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_direct_receipts FROM PUBLIC;
CREATE FUNCTION energy_direct_begin_v1(p_key text,p_hash text,p_kind text,p_quantity bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE rid uuid;c energy_direct_receipts%ROWTYPE;BEGIN
 IF p_hash!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 rid:=energy_reserve_v1(p_key,p_kind,p_quantity);SELECT * INTO c FROM energy_direct_receipts WHERE request_id=rid FOR UPDATE;
 IF FOUND THEN
  IF c.input_hash<>p_hash THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF c.state='done' THEN RETURN jsonb_build_object('id',rid,'result',c.result);END IF;
  IF c.state='running' AND c.lease_until>now() THEN RAISE EXCEPTION 'energy_request_running';END IF;
  UPDATE energy_direct_receipts SET state='running',lease_until=now()+interval '180 seconds' WHERE request_id=rid;
 ELSE INSERT INTO energy_direct_receipts(request_id,input_hash) VALUES(rid,p_hash);END IF;
 RETURN jsonb_build_object('id',rid);
END $$;
CREATE FUNCTION energy_direct_finish_v1(p_request uuid,p_result text,p_success boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE qty bigint;BEGIN
 SELECT authorized_quantity INTO qty FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id WHERE r.id=p_request AND a.learner_id=app_current_learner_id();IF NOT FOUND THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 PERFORM energy_finish_v1(p_request,CASE WHEN p_success THEN qty ELSE 0 END);
 UPDATE energy_direct_receipts SET result=CASE WHEN p_success THEN p_result END,state=CASE WHEN p_success THEN 'done' ELSE 'failed' END,lease_until=now() WHERE request_id=p_request AND (state<>'done' OR p_success);
END $$;
REVOKE ALL ON FUNCTION energy_direct_begin_v1(text,text,text,bigint),energy_direct_finish_v1(uuid,text,boolean) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_v1(integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_direct_begin_v1(text,text,text,bigint),energy_direct_finish_v1(uuid,text,boolean) TO %I',r.rolname);END LOOP;END $$;

ALTER FUNCTION energy_read_v1(integer) RENAME TO energy_read_before_direct_v1;
CREATE FUNCTION energy_read_v1(p_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r record;BEGIN
 PERFORM assert_learner_access_v1(app_current_learner_id());
 FOR r IN SELECT e.id,e.delivered_quantity FROM energy_requests e JOIN energy_accounts a ON a.id=e.account_id JOIN energy_direct_receipts c ON c.request_id=e.id WHERE a.learner_id=app_current_learner_id() AND e.state='held' AND c.state='running' AND c.lease_until<now() LOOP PERFORM energy_finish_v1(r.id,r.delivered_quantity,true);END LOOP;
 RETURN energy_read_before_direct_v1(p_page);
END $$;
REVOKE ALL ON FUNCTION energy_read_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_before_direct_v1(integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_read_v1(integer) TO %I',r.rolname);END LOOP;END $$;
