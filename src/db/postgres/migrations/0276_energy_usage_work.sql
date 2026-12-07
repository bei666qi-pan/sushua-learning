CREATE OR REPLACE FUNCTION energy_usage_balance_v2(p_request uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;a energy_accounts%ROWTYPE;totals jsonb;rates jsonb;BEGIN
 SELECT e.* INTO r FROM energy_requests e JOIN energy_accounts owner ON owner.id=e.account_id WHERE e.id=p_request AND owner.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 a:=energy_refresh_v1(r.account_id);SELECT * INTO r FROM energy_requests WHERE id=p_request;
 SELECT u.rates INTO STRICT rates FROM energy_usage_requests u WHERE u.request_id=p_request;
 SELECT jsonb_build_object('inputChars',coalesce(sum(quantity) FILTER(WHERE dimension='inputChars'),0),'outputChars',coalesce(sum(quantity) FILTER(WHERE dimension='outputChars'),0),'audioMs',coalesce(sum(quantity) FILTER(WHERE dimension='audioMs'),0),'images',coalesce(sum(quantity) FILTER(WHERE dimension='images'),0)) INTO totals FROM energy_usage_events WHERE request_id=p_request;
 RETURN jsonb_build_object('rates',rates,'usage',totals,'unlimited',r.unlimited,'points',a.daily+a.bonus+r.spent+r.held_daily+r.held_bonus,'events',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',event_key,'dimension',dimension,'quantity',quantity)),'[]'::jsonb) FROM energy_usage_events WHERE request_id=p_request));
END $$;
CREATE FUNCTION energy_usage_hold_v2(p_request uuid,p_estimate jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;rates jsonb;points bigint;BEGIN
 SELECT e.* INTO r FROM energy_requests e JOIN energy_accounts owner ON owner.id=e.account_id WHERE e.id=p_request AND owner.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 SELECT u.rates INTO STRICT rates FROM energy_usage_requests u WHERE u.request_id=p_request;
 points:=energy_usage_cost_v2(p_estimate,rates);
 BEGIN PERFORM energy_reserve_v1(r.request_key,r.kind,greatest(points,r.delivered_quantity),true);
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'energy_insufficient' THEN RAISE;END IF;
  UPDATE energy_requests SET required_quantity=greatest(coalesce(required_quantity,0),points) WHERE id=p_request;
  RETURN false;
 END;
 UPDATE energy_requests SET required_quantity=NULL WHERE id=p_request;
 RETURN true;
END $$;
CREATE FUNCTION energy_usage_link_v2(p_request uuid,p_source text,p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE owner_id uuid;prior uuid;BEGIN
 IF p_source<>'course' THEN RAISE EXCEPTION 'invalid_energy_work';END IF;
 SELECT learner_id INTO owner_id FROM course_jobs WHERE id=p_id;
 IF owner_id IS DISTINCT FROM app_current_learner_id() OR NOT EXISTS(SELECT 1 FROM energy_usage_requests u JOIN energy_requests r ON r.id=u.request_id JOIN energy_accounts a ON a.id=r.account_id WHERE r.id=p_request AND a.learner_id=owner_id) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 INSERT INTO energy_work_links(source,resource_id,learner_id,request_id) VALUES(p_source,p_id,owner_id,p_request) ON CONFLICT DO NOTHING;
 SELECT request_id INTO prior FROM energy_work_links WHERE source=p_source AND resource_id=p_id;
 IF prior IS DISTINCT FROM p_request THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
END $$;
-- Existing terminal hooks close the same account ledger; a v2 request already
-- settled each publication atomically and needs only its unused hold released.
DO $$ DECLARE definition text;boundary text;BEGIN
 definition:=pg_get_functiondef('energy_work_finish_v1(text,uuid,boolean)'::regprocedure);
 boundary:='IF NOT FOUND THEN RETURN;END IF;';
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'usage_finish_boundary_not_found';END IF;
 EXECUTE replace(definition,boundary,$new$IF NOT FOUND THEN RETURN;END IF;
 IF EXISTS(SELECT 1 FROM energy_usage_requests WHERE request_id=r.id) THEN
  PERFORM energy_usage_record_v2(r.id,'[]'::jsonb,false,true);RETURN;
 END IF;$new$);
END $$;
REVOKE ALL ON FUNCTION energy_usage_balance_v2(uuid),energy_usage_hold_v2(uuid,jsonb),energy_usage_link_v2(uuid,text,uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_usage_balance_v2(uuid),energy_usage_hold_v2(uuid,jsonb),energy_usage_link_v2(uuid,text,uuid),energy_usage_open_v2(text,text,text,jsonb,text,uuid),energy_usage_record_v2(uuid,jsonb,boolean,boolean) TO %I',r.rolname);
 END LOOP;
END $$;
