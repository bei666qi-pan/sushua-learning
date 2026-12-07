-- Preserve recovery anchors when only prices/rewards change, and migrate guest obligations without a fresh daily gift.
CREATE OR REPLACE FUNCTION energy_ensure_v1(p_learner uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid;aid uuid;guest energy_accounts%ROWTYPE;c jsonb;BEGIN
 PERFORM assert_learner_access_v1(p_learner);
 SELECT user_id INTO uid FROM learners WHERE id=p_learner;IF NOT FOUND THEN RAISE EXCEPTION 'learner_not_found';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-owner:'||coalesce(uid,p_learner)::text,0));
 SELECT config INTO c FROM energy_policy WHERE id;
 IF uid IS NULL THEN
  INSERT INTO energy_accounts(learner_id,daily) VALUES(p_learner,(c->'guest'->>'capacity')::integer) ON CONFLICT(learner_id) DO NOTHING;
  SELECT id INTO aid FROM energy_accounts WHERE learner_id=p_learner;
 ELSE
  SELECT * INTO guest FROM energy_accounts WHERE learner_id=p_learner AND user_id IS NULL FOR UPDATE;
  IF FOUND AND NOT EXISTS(SELECT 1 FROM energy_accounts WHERE user_id=uid) THEN
   UPDATE energy_accounts SET user_id=uid,daily=least(coalesce(capacity_override,(c->'registered'->>'capacity')::integer),daily+greatest(0,(c->'registered'->>'capacity')::integer-(c->'guest'->>'capacity')::integer)),recovered_at=now() WHERE id=guest.id;
  END IF;
  aid:=energy_user_account_v1(uid);
  IF guest.id IS NOT NULL AND guest.id<>aid THEN
   -- Move unfinished obligations and history; never copy another initial gift.
   UPDATE energy_requests SET account_id=aid WHERE account_id=guest.id;
   UPDATE energy_ledger SET account_id=aid,event_key='merged:'||guest.id::text||':'||event_key WHERE account_id=guest.id;
   UPDATE energy_accounts SET daily=least(coalesce(capacity_override,guest.capacity_override,(c->'registered'->>'capacity')::integer),guest.daily+greatest(0,coalesce(capacity_override,guest.capacity_override,(c->'registered'->>'capacity')::integer)-coalesce(guest.capacity_override,(c->'guest'->>'capacity')::integer))),bonus=bonus+guest.bonus,capacity_override=coalesce(capacity_override,guest.capacity_override),recovery_override=coalesce(recovery_override,guest.recovery_override),recovered_at=now(),version=version+1 WHERE id=aid;
   UPDATE energy_accounts SET learner_id=NULL,daily=0,bonus=0 WHERE id=guest.id;
  END IF;
  UPDATE energy_accounts SET learner_id=p_learner WHERE id=aid AND learner_id IS DISTINCT FROM p_learner;
 END IF;
 PERFORM energy_refresh_v1(aid);RETURN aid;
END $$;
CREATE OR REPLACE FUNCTION console_energy_save_v1(p_version integer,p_config jsonb,p_unlimited boolean,p_key uuid,p_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE old energy_policy%ROWTYPE;payload jsonb;prior energy_admin_operations%ROWTYPE;v jsonb;k text;result jsonb;BEGIN
 payload:=jsonb_build_object('version',p_version,'config',p_config,'unlimited',p_unlimited,'reason',p_reason);
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-admin:'||p_key::text,0));SELECT * INTO prior FROM energy_admin_operations WHERE key=p_key;
 IF FOUND THEN IF prior.payload<>payload THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;RETURN prior.result;END IF;
 IF p_unlimited IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 OR p_config IS NULL OR jsonb_typeof(p_config)<>'object' THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p_config))<>6 OR NOT p_config ?& ARRAY['registered','guest','registrationReward','invitationReward','invitationDailyLimit','prices'] THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 FOREACH k IN ARRAY ARRAY['registered','guest'] LOOP
  v:=p_config->k;
  IF jsonb_typeof(v)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(v))<>2 OR NOT v ?& ARRAY['capacity','recoverySeconds'] OR (v->>'capacity')!~'^[0-9]+$' OR (v->>'recoverySeconds')!~'^[0-9]+$' OR (v->>'capacity')::bigint NOT BETWEEN 1 AND 1000000 OR (v->>'recoverySeconds')::bigint NOT BETWEEN 1 AND 86400 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['registrationReward','invitationReward','invitationDailyLimit'] LOOP
 IF (p_config->>k)!~'^[0-9]+$' OR (p_config->>k)::bigint NOT BETWEEN 0 AND 1000000 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;END LOOP;
 IF jsonb_typeof(p_config->'prices')<>'object' OR (SELECT count(*) FROM jsonb_object_keys(p_config->'prices'))<>6 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;
 FOREACH k IN ARRAY ARRAY['chat','document','audio','questions','cards','speech'] LOOP
 v:=p_config->'prices'->k;
 IF v IS NULL OR jsonb_typeof(v)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(v))<>2 OR NOT v ?& ARRAY['units','points'] OR (v->>'units')!~'^[0-9]+$' OR (v->>'points')!~'^[0-9]+$' OR (v->>'units')::bigint NOT BETWEEN 1 AND 86400000 OR (v->>'points')::bigint NOT BETWEEN 1 AND 1000000 THEN RAISE EXCEPTION 'invalid_energy_config';END IF;END LOOP;
 SELECT * INTO STRICT old FROM energy_policy WHERE id FOR UPDATE;IF old.version<>p_version THEN RAISE EXCEPTION 'energy_version_conflict';END IF;
 -- Materialize earned recovery under the previous schedule before changing it.
 IF p_config->'registered' IS DISTINCT FROM old.config->'registered' OR p_config->'guest' IS DISTINCT FROM old.config->'guest' THEN
  PERFORM energy_refresh_v1(id) FROM energy_accounts;UPDATE energy_accounts SET recovered_at=now();
 END IF;
 IF p_unlimited<>old.unlimited THEN
  IF p_unlimited THEN UPDATE energy_policy SET previous_budget_mode=(SELECT mode FROM budget_policy WHERE id) WHERE id;UPDATE budget_policy SET mode='observe',version=version+1 WHERE id;
  ELSE UPDATE budget_policy SET mode=coalesce(old.previous_budget_mode,'enforce'),version=version+1 WHERE id;END IF;
 END IF;
 UPDATE energy_policy SET config=p_config,unlimited=p_unlimited,version=version+1 WHERE id;
 INSERT INTO console_audit(action,target,details) VALUES('energy.policy','site',jsonb_build_object('actor',session_user,'reason',p_reason,'before',to_jsonb(old)-'activated_at','after',payload));
 result:=console_energy_read_v1();INSERT INTO energy_admin_operations VALUES(p_key,payload,result,now());RETURN result;
END $$;
CREATE OR REPLACE FUNCTION console_energy_account_v1(p_ref text,p_version integer,p_delta bigint,p_capacity integer,p_seconds integer,p_key uuid,p_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE lid uuid;aid uuid;a energy_accounts%ROWTYPE;payload jsonb;prior energy_admin_operations%ROWTYPE;result jsonb;BEGIN
 payload:=jsonb_build_object('ref',p_ref,'version',p_version,'delta',p_delta,'capacity',p_capacity,'seconds',p_seconds,'reason',p_reason);
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-admin:'||p_key::text,0));SELECT * INTO prior FROM energy_admin_operations WHERE key=p_key;
 IF FOUND THEN IF prior.payload<>payload THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;RETURN prior.result;END IF;
 IF length(trim(p_reason)) NOT BETWEEN 1 AND 500 OR p_delta NOT BETWEEN -1000000 AND 1000000 OR p_capacity NOT BETWEEN 1 AND 1000000 OR p_seconds NOT BETWEEN 1 AND 86400 THEN RAISE EXCEPTION 'invalid_energy_adjustment';END IF;
 SELECT learner_id INTO lid FROM learner_observation_names WHERE 'u'||number=p_ref;IF lid IS NULL THEN RAISE EXCEPTION 'energy_not_found';END IF;
 -- Admin adjustment remains available for a banned account.
 SELECT id INTO aid FROM energy_accounts WHERE learner_id=lid;IF aid IS NULL THEN RAISE EXCEPTION 'energy_not_found';END IF;
 a:=energy_refresh_v1(aid);IF a.version<>p_version THEN RAISE EXCEPTION 'energy_version_conflict';END IF;
 IF a.bonus+p_delta<0 THEN RAISE EXCEPTION 'invalid_energy_adjustment';END IF;
 UPDATE energy_accounts SET bonus=bonus+p_delta,capacity_override=p_capacity,recovery_override=p_seconds,recovered_at=CASE WHEN capacity_override IS DISTINCT FROM p_capacity OR recovery_override IS DISTINCT FROM p_seconds THEN now() ELSE recovered_at END,version=version+1 WHERE id=aid;
 INSERT INTO energy_ledger(account_id,event_key,kind,bonus_delta,note) VALUES(aid,'admin:'||p_key::text,'adjustment',p_delta,p_reason);
 INSERT INTO console_audit(action,target,details) VALUES('energy.account',p_ref,jsonb_build_object('actor',session_user,'before',to_jsonb(a),'after',payload));
 result:=console_energy_read_v1(p_ref);INSERT INTO energy_admin_operations VALUES(p_key,payload,result,now());RETURN result;
END $$;
