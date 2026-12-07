-- Deleting learning content erases replay payloads, while balances and one-time rewards survive.
ALTER TABLE energy_accounts ADD COLUMN data_revision integer NOT NULL DEFAULT 0;
CREATE TABLE energy_data_clears(operation_id uuid PRIMARY KEY REFERENCES learning_data_operations(id) ON DELETE CASCADE,account_id uuid NOT NULL REFERENCES energy_accounts(id));
ALTER TABLE energy_data_clears ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_data_clears FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_data_clears FROM PUBLIC;
CREATE OR REPLACE FUNCTION energy_direct_begin_v1(p_key text,p_hash text,p_kind text,p_quantity bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE rid uuid;aid uuid;revision integer;c energy_direct_receipts%ROWTYPE;BEGIN
 IF p_hash!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());SELECT data_revision INTO revision FROM energy_accounts WHERE id=aid;
 rid:=energy_reserve_v1(p_key||':'||revision::text,p_kind,p_quantity);SELECT * INTO c FROM energy_direct_receipts WHERE request_id=rid FOR UPDATE;
 IF FOUND THEN
  IF c.input_hash<>p_hash THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF c.state='done' THEN RETURN jsonb_build_object('id',rid,'result',c.result);END IF;
  IF c.state='running' AND c.lease_until>now() THEN RAISE EXCEPTION 'energy_request_running';END IF;
  UPDATE energy_direct_receipts SET state='running',lease_until=now()+interval '180 seconds' WHERE request_id=rid;
 ELSE INSERT INTO energy_direct_receipts(request_id,input_hash) VALUES(rid,p_hash);END IF;
 RETURN jsonb_build_object('id',rid);
END $$;
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_energy_cache_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;aid uuid;inserted uuid;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 IF op.state='complete' THEN RETURN;END IF;
 PERFORM finish_learning_delete_before_energy_cache_v1(p_id);
 SELECT id INTO aid FROM energy_accounts WHERE learner_id=op.learner_id;
 IF aid IS NOT NULL THEN
  INSERT INTO energy_data_clears VALUES(p_id,aid) ON CONFLICT DO NOTHING RETURNING operation_id INTO inserted;
  IF inserted IS NOT NULL THEN
   UPDATE energy_accounts SET data_revision=data_revision+1 WHERE id=aid;
   UPDATE energy_direct_receipts c SET result=NULL,state='failed',lease_until=now() FROM energy_requests r WHERE r.id=c.request_id AND r.account_id=aid;
  END IF;
 END IF;
END $$;
REVOKE ALL ON FUNCTION finish_learning_delete_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'finish_learning_delete_before_energy_cache_v1(uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION finish_learning_delete_v1(uuid) TO %I',r.rolname);END LOOP;END $$;
