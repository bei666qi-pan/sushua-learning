ALTER TABLE users ADD COLUMN energy_inviter_id uuid REFERENCES users(id) ON DELETE SET NULL;
-- User energy is separate from provider cost accounting and survives learning-data deletion.
CREATE TABLE energy_policy (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), version integer NOT NULL DEFAULT 0,
 unlimited boolean NOT NULL DEFAULT false, previous_budget_mode text,
 activated_at timestamptz NOT NULL DEFAULT now(),
 config jsonb NOT NULL DEFAULT '{"registered":{"capacity":200,"recoverySeconds":180},"guest":{"capacity":40,"recoverySeconds":360},"registrationReward":200,"invitationReward":100,"invitationDailyLimit":10,"prices":{"chat":{"units":1,"points":1},"document":{"units":10,"points":5},"audio":{"units":300000,"points":5},"questions":{"units":5,"points":1},"cards":{"units":5,"points":1},"speech":{"units":1000,"points":2}}}'
);
INSERT INTO energy_policy(id) VALUES(true);
CREATE TABLE energy_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid UNIQUE REFERENCES users(id) ON DELETE SET NULL,
 learner_id uuid UNIQUE REFERENCES learners(id) ON DELETE SET NULL,
 daily bigint NOT NULL CHECK(daily>=0), bonus bigint NOT NULL DEFAULT 0 CHECK(bonus>=0),
 capacity_override integer CHECK(capacity_override BETWEEN 1 AND 1000000),
 recovery_override integer CHECK(recovery_override BETWEEN 1 AND 86400),
 recovered_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 0,
 invite_code text UNIQUE NOT NULL DEFAULT replace(gen_random_uuid()::text,'-',''),
 registration_awarded boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE energy_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),account_id uuid NOT NULL REFERENCES energy_accounts(id),
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 240),kind text NOT NULL CHECK(kind IN ('chat','document','audio','questions','cards','speech')),
 price jsonb NOT NULL, policy_version integer NOT NULL, unlimited boolean NOT NULL,
 authorized_quantity bigint NOT NULL CHECK(authorized_quantity>=0), delivered_quantity bigint NOT NULL DEFAULT 0 CHECK(delivered_quantity>=0),
 held_daily bigint NOT NULL DEFAULT 0 CHECK(held_daily>=0),held_bonus bigint NOT NULL DEFAULT 0 CHECK(held_bonus>=0),
 spent bigint NOT NULL DEFAULT 0 CHECK(spent>=0), state text NOT NULL DEFAULT 'held' CHECK(state IN ('held','settled','released')),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(account_id,request_key)
);
CREATE TABLE energy_ledger (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,account_id uuid NOT NULL REFERENCES energy_accounts(id),
 request_id uuid REFERENCES energy_requests(id),event_key text NOT NULL,kind text NOT NULL,
 daily_delta bigint NOT NULL DEFAULT 0,bonus_delta bigint NOT NULL DEFAULT 0,
 note text NOT NULL DEFAULT '',created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(account_id,event_key)
);
CREATE INDEX energy_ledger_account_time ON energy_ledger(account_id,id DESC);
CREATE TABLE energy_registrations (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 inviter_id uuid REFERENCES users(id),state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','awarded','limit','invalid','no_inviter')),
 points integer NOT NULL DEFAULT 0,processed_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),CHECK(inviter_id IS DISTINCT FROM user_id)
);
CREATE INDEX energy_invites_daily ON energy_registrations(inviter_id,processed_at) WHERE state='awarded';
CREATE TABLE account_access (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,banned boolean NOT NULL DEFAULT false,
 reason text NOT NULL DEFAULT '',version integer NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE revoked_account_sessions(token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at timestamptz NOT NULL);
CREATE INDEX revoked_account_sessions_expiry ON revoked_account_sessions(expires_at);
CREATE TABLE energy_admin_operations(key uuid PRIMARY KEY,payload jsonb NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['energy_policy','energy_accounts','energy_requests','energy_ledger','energy_registrations','account_access','revoked_account_sessions','energy_admin_operations'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',t);
 END LOOP;
END $$;

CREATE FUNCTION energy_unlimited_v1() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT unlimited FROM energy_policy WHERE id $$;
CREATE FUNCTION assert_user_access_v1(p_user uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM account_access WHERE user_id=p_user AND banned) THEN RAISE EXCEPTION 'account_banned'; END IF;
END $$;
CREATE FUNCTION assert_learner_access_v1(p_learner uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 PERFORM assert_user_access_v1((SELECT user_id FROM learners WHERE id=p_learner));
END $$;
CREATE FUNCTION energy_refresh_v1(p_account uuid) RETURNS energy_accounts LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a energy_accounts%ROWTYPE;c jsonb;cap integer;seconds integer;ticks bigint;BEGIN
 SELECT * INTO STRICT a FROM energy_accounts WHERE id=p_account FOR UPDATE;
 SELECT config->CASE WHEN a.user_id IS NULL THEN 'guest' ELSE 'registered' END INTO c FROM energy_policy WHERE id;
 cap:=coalesce(a.capacity_override,(c->>'capacity')::integer);seconds:=coalesce(a.recovery_override,(c->>'recoverySeconds')::integer);
 ticks:=greatest(0,floor(extract(epoch FROM now()-a.recovered_at)/seconds)::bigint);
 UPDATE energy_accounts SET daily=least(cap,daily+ticks),recovered_at=CASE WHEN daily+ticks>=cap THEN now() ELSE recovered_at+ticks*seconds*interval '1 second' END WHERE id=a.id RETURNING * INTO a;
 RETURN a;
END $$;
CREATE FUNCTION energy_user_account_v1(p_user uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;c jsonb;BEGIN
 SELECT config INTO c FROM energy_policy WHERE id;
 INSERT INTO energy_accounts(user_id,learner_id,daily) VALUES(p_user,(SELECT id FROM learners WHERE user_id=p_user),(c->'registered'->>'capacity')::integer) ON CONFLICT(user_id) DO NOTHING;
 SELECT id INTO STRICT aid FROM energy_accounts WHERE user_id=p_user FOR UPDATE;
 IF NOT (SELECT registration_awarded FROM energy_accounts WHERE id=aid) AND (EXISTS(SELECT 1 FROM auth_accounts WHERE user_id=p_user) OR EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=p_user) OR EXISTS(SELECT 1 FROM users WHERE id=p_user AND email_verified)) THEN
  UPDATE energy_accounts SET bonus=bonus+(c->>'registrationReward')::integer,registration_awarded=true,version=version+1 WHERE id=aid;
  INSERT INTO energy_ledger(account_id,event_key,kind,bonus_delta) VALUES(aid,'registration','registration',(c->>'registrationReward')::integer) ON CONFLICT DO NOTHING;
 END IF;
 RETURN aid;
END $$;
CREATE FUNCTION energy_ensure_v1(p_learner uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
   UPDATE energy_accounts SET user_id=uid,daily=(c->'registered'->>'capacity')::integer,recovered_at=now() WHERE id=guest.id;
  END IF;
  aid:=energy_user_account_v1(uid);
  IF guest.id IS NOT NULL AND guest.id<>aid THEN
   -- Move unfinished obligations and history; never copy another initial gift.
   UPDATE energy_requests SET account_id=aid WHERE account_id=guest.id;
   UPDATE energy_ledger SET account_id=aid,event_key='merged:'||guest.id::text||':'||event_key WHERE account_id=guest.id;
   UPDATE energy_accounts SET bonus=bonus+guest.bonus,version=version+1 WHERE id=aid;
   UPDATE energy_accounts SET learner_id=NULL,daily=0,bonus=0 WHERE id=guest.id;
  END IF;
  UPDATE energy_accounts SET learner_id=p_learner WHERE id=aid AND learner_id IS DISTINCT FROM p_learner;
 END IF;
 PERFORM energy_refresh_v1(aid);RETURN aid;
END $$;
CREATE FUNCTION energy_snapshot_for_v1(p_account uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE a energy_accounts%ROWTYPE;p energy_policy%ROWTYPE;c jsonb;cap integer;seconds integer;daily bigint;used integer;BEGIN
 SELECT * INTO STRICT a FROM energy_accounts WHERE id=p_account;SELECT * INTO p FROM energy_policy WHERE id;
 c:=p.config->CASE WHEN a.user_id IS NULL THEN 'guest' ELSE 'registered' END;cap:=coalesce(a.capacity_override,(c->>'capacity')::integer);seconds:=coalesce(a.recovery_override,(c->>'recoverySeconds')::integer);
 daily:=least(cap,a.daily+greatest(0,floor(extract(epoch FROM now()-a.recovered_at)/seconds)::bigint));
 SELECT count(*) INTO used FROM energy_registrations WHERE inviter_id=a.user_id AND state='awarded' AND processed_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai';
 RETURN jsonb_build_object('accountId',a.id,'kind',CASE WHEN a.user_id IS NULL THEN 'guest' ELSE 'user' END,'daily',daily,'bonus',a.bonus,'capacity',cap,'capacityOverride',a.capacity_override,'recoveryOverride',a.recovery_override,'recoverySeconds',seconds,'nextRecoveryAt',CASE WHEN daily<cap THEN a.recovered_at+(floor(extract(epoch FROM now()-a.recovered_at)/seconds)+1)*seconds*interval '1 second' END,'serverTime',now(),'unlimited',p.unlimited,'version',a.version,'prices',p.config->'prices','registrationReward',p.config->'registrationReward','invitationReward',p.config->'invitationReward','invitationDailyLimit',p.config->'invitationDailyLimit','invitationRemaining',greatest(0,(p.config->>'invitationDailyLimit')::integer-used),'inviteCode',CASE WHEN a.user_id IS NOT NULL THEN a.invite_code END,'invitedCount',(SELECT count(*) FROM energy_registrations WHERE inviter_id=a.user_id AND state='awarded'));
END $$;
CREATE FUNCTION energy_read_v1(p_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;BEGIN
 IF app_current_learner_id() IS NULL OR p_page NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());
 RETURN energy_snapshot_for_v1(aid)||jsonb_build_object('ledger',coalesce((SELECT jsonb_agg(x ORDER BY x.id DESC) FROM(SELECT id,kind,daily_delta AS "dailyDelta",bonus_delta AS "bonusDelta",note,created_at AS "createdAt" FROM energy_ledger WHERE account_id=aid ORDER BY id DESC OFFSET (p_page-1)*20 LIMIT 20)x),'[]'::jsonb));
END $$;
CREATE FUNCTION energy_reserve_v1(p_key text,p_kind text,p_quantity bigint,p_extend boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;a energy_accounts%ROWTYPE;r energy_requests%ROWTYPE;p energy_policy%ROWTYPE;price jsonb;cost bigint;delta bigint;d bigint;b bigint;frozen jsonb;BEGIN
 IF p_kind NOT IN ('chat','document','audio','questions','cards','speech') OR p_quantity NOT BETWEEN 0 AND 86400000 OR length(p_key) NOT BETWEEN 1 AND 240 OR app_current_learner_id() IS NULL THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());SELECT * INTO a FROM energy_accounts WHERE id=aid FOR UPDATE;
 SELECT * INTO r FROM energy_requests WHERE account_id=aid AND request_key=p_key FOR UPDATE;
 IF FOUND THEN
  IF r.kind<>p_kind THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF p_quantity>r.authorized_quantity AND NOT p_extend THEN RAISE EXCEPTION 'energy_confirmation_required';END IF;
  IF p_quantity<=r.authorized_quantity AND r.state<>'released' THEN RETURN r.id;END IF;
  price:=r.price;
 ELSE
  SELECT * INTO p FROM energy_policy WHERE id;
  frozen:=nullif(current_setting('app.energy_policy',true),'')::jsonb;
  IF frozen IS NOT NULL THEN p.config:=frozen->'config';p.version:=(frozen->>'version')::integer;p.unlimited:=(frozen->>'unlimited')::boolean;END IF;
  price:=p.config->'prices'->p_kind;
  INSERT INTO energy_requests(account_id,request_key,kind,price,policy_version,unlimited,authorized_quantity) VALUES(aid,p_key,p_kind,price,p.version,p.unlimited,p_quantity) RETURNING * INTO r;
 END IF;
 cost:=CASE WHEN r.unlimited THEN 0 ELSE ceil(p_quantity::numeric/(price->>'units')::integer)::bigint*(price->>'points')::integer END;
 delta:=greatest(0,cost-r.spent-r.held_daily-r.held_bonus);
 IF a.daily+a.bonus<delta THEN RAISE EXCEPTION 'energy_insufficient';END IF;
 d:=least(a.daily,delta);b:=delta-d;
 UPDATE energy_accounts SET daily=daily-d,bonus=bonus-b,version=version+CASE WHEN delta>0 THEN 1 ELSE 0 END WHERE id=aid;
 UPDATE energy_requests SET authorized_quantity=greatest(authorized_quantity,p_quantity),held_daily=held_daily+d,held_bonus=held_bonus+b,state='held',updated_at=now() WHERE id=r.id;
 IF delta>0 THEN INSERT INTO energy_ledger(account_id,request_id,event_key,kind,daily_delta,bonus_delta) VALUES(aid,r.id,'reserve:'||r.id::text||':'||a.version::text,'reserve',-d,-b) ON CONFLICT DO NOTHING;END IF;
 RETURN r.id;
END $$;
CREATE FUNCTION energy_finish_v1(p_request uuid,p_delivered bigint,p_final boolean DEFAULT true) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;a energy_accounts%ROWTYPE;cost bigint;extra bigint;rd bigint;rb bigint;cap integer;BEGIN
 SELECT * INTO r FROM energy_requests WHERE id=p_request;IF NOT FOUND THEN RETURN;END IF;
 SELECT * INTO STRICT a FROM energy_accounts WHERE id=r.account_id FOR UPDATE;
 IF a.learner_id IS DISTINCT FROM app_current_learner_id() AND (a.user_id IS NULL OR a.user_id IS DISTINCT FROM app_current_user_id()) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 SELECT * INTO r FROM energy_requests WHERE id=p_request FOR UPDATE;
 p_delivered:=greatest(p_delivered,r.delivered_quantity);
 IF p_delivered>r.authorized_quantity THEN RAISE EXCEPTION 'invalid_energy_delivery';END IF;
 IF r.state<>'held' THEN RETURN;END IF;
 cost:=CASE WHEN r.unlimited THEN 0 ELSE ceil(p_delivered::numeric/(r.price->>'units')::integer)::bigint*(r.price->>'points')::integer END;
 extra:=greatest(0,cost-r.spent);rd:=least(r.held_daily,extra);rb:=extra-rd;
 IF rb>r.held_bonus THEN RAISE EXCEPTION 'energy_confirmation_required';END IF;
 UPDATE energy_requests SET spent=cost,delivered_quantity=p_delivered,held_daily=held_daily-rd,held_bonus=held_bonus-rb,updated_at=now() WHERE id=r.id RETURNING * INTO r;
 IF extra>0 THEN INSERT INTO energy_ledger(account_id,request_id,event_key,kind,note) VALUES(a.id,r.id,'settle:'||r.id::text||':'||cost::text,'settle',cost::text) ON CONFLICT DO NOTHING;END IF;
 IF p_final THEN
  SELECT coalesce(a.capacity_override,(config->CASE WHEN a.user_id IS NULL THEN 'guest' ELSE 'registered' END->>'capacity')::integer) INTO cap FROM energy_policy WHERE id;
  -- A refunded unit is not lost merely because natural recovery filled the daily bucket.
  UPDATE energy_accounts SET daily=least(cap,daily+r.held_daily),bonus=bonus+r.held_bonus+greatest(0,daily+r.held_daily-cap),version=version+1 WHERE id=a.id;
  IF r.held_daily+r.held_bonus>0 THEN INSERT INTO energy_ledger(account_id,request_id,event_key,kind,daily_delta,bonus_delta) VALUES(a.id,r.id,'release:'||r.id::text||':'||r.updated_at::text,'release',r.held_daily,r.held_bonus);END IF;
  UPDATE energy_requests SET held_daily=0,held_bonus=0,state=CASE WHEN spent>0 OR delivered_quantity>0 THEN 'settled' ELSE 'released' END WHERE id=r.id;
 END IF;
END $$;
CREATE FUNCTION energy_confirm_v1(p_request uuid,p_quantity bigint) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;BEGIN
 SELECT r0.* INTO r FROM energy_requests r0 JOIN energy_accounts a ON a.id=r0.account_id WHERE r0.id=p_request AND a.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_not_found';END IF;
 RETURN energy_reserve_v1(r.request_key,r.kind,p_quantity,true);
END $$;
CREATE FUNCTION energy_register_v1(p_user uuid,p_inviter uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE e energy_registrations%ROWTYPE;a uuid;i uuid;c jsonb;n integer;award_points integer;BEGIN
 IF p_inviter=p_user THEN p_inviter:=NULL;END IF;
 INSERT INTO energy_registrations(user_id,inviter_id) VALUES(p_user,p_inviter) ON CONFLICT DO NOTHING;
 SELECT * INTO e FROM energy_registrations WHERE user_id=p_user FOR UPDATE;
 IF NOT (EXISTS(SELECT 1 FROM auth_accounts WHERE user_id=p_user) OR EXISTS(SELECT 1 FROM auth_sessions WHERE user_id=p_user) OR EXISTS(SELECT 1 FROM users WHERE id=p_user AND email_verified)) THEN RETURN;END IF;
 -- Serialize invite awards by inviter, including the Beijing midnight boundary.
 IF e.inviter_id IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('energy-invite:'||e.inviter_id::text,0));END IF;
 a:=energy_user_account_v1(p_user);
 IF e.state<>'pending' THEN RETURN;END IF;
 SELECT config INTO c FROM energy_policy WHERE id;
 IF e.inviter_id IS NULL THEN UPDATE energy_registrations SET state='no_inviter',processed_at=now() WHERE user_id=p_user;RETURN;END IF;
 IF EXISTS(SELECT 1 FROM account_access WHERE user_id IN(p_user,e.inviter_id) AND banned) THEN UPDATE energy_registrations SET state='invalid',processed_at=now() WHERE user_id=p_user;RETURN;END IF;
 SELECT count(*) INTO n FROM energy_registrations WHERE inviter_id=e.inviter_id AND state='awarded' AND processed_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai';
 IF n>=(c->>'invitationDailyLimit')::integer THEN UPDATE energy_registrations SET state='limit',processed_at=now() WHERE user_id=p_user;RETURN;END IF;
 i:=energy_user_account_v1(e.inviter_id);award_points:=(c->>'invitationReward')::integer;
 UPDATE energy_accounts SET bonus=bonus+award_points,version=version+1 WHERE id IN(a,i);
 INSERT INTO energy_ledger(account_id,event_key,kind,bonus_delta) VALUES(a,'invitee:'||p_user::text,'invitation',award_points),(i,'inviter:'||p_user::text,'invitation',award_points) ON CONFLICT DO NOTHING;
 UPDATE energy_registrations SET state='awarded',points=award_points,processed_at=now() WHERE user_id=p_user;
END $$;
CREATE FUNCTION energy_auth_account_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN PERFORM energy_register_v1(NEW.user_id,(SELECT energy_inviter_id FROM users WHERE id=NEW.user_id));RETURN NEW;END $$;
CREATE TRIGGER energy_completed_signup AFTER INSERT ON auth_accounts FOR EACH ROW EXECUTE FUNCTION energy_auth_account_v1();
CREATE TRIGGER energy_completed_otp_signup AFTER INSERT ON auth_sessions FOR EACH ROW EXECUTE FUNCTION energy_auth_account_v1();
CREATE FUNCTION energy_guard_session_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN PERFORM assert_user_access_v1(NEW.user_id);RETURN NEW;END $$;
CREATE TRIGGER energy_session_access BEFORE INSERT ON auth_sessions FOR EACH ROW EXECUTE FUNCTION energy_guard_session_v1();
CREATE FUNCTION assert_revoked_session_v1(p_hash text) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM revoked_account_sessions WHERE token_hash=p_hash AND expires_at>now()) THEN
  IF EXISTS(SELECT 1 FROM revoked_account_sessions r JOIN account_access s ON s.user_id=r.user_id WHERE r.token_hash=p_hash AND s.banned) THEN RAISE EXCEPTION 'account_banned';END IF;
  RAISE EXCEPTION 'authentication_required';
 END IF;
END $$;
CREATE FUNCTION energy_inviter_v1(p_code text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT a.user_id FROM energy_accounts a LEFT JOIN account_access s ON s.user_id=a.user_id WHERE a.invite_code=p_code AND a.user_id IS NOT NULL AND NOT coalesce(s.banned,false) $$;
CREATE FUNCTION console_energy_read_v1(p_ref text DEFAULT '',p_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE lid uuid;aid uuid;uid uuid;p energy_policy%ROWTYPE;BEGIN
 IF p_page NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'invalid_energy_page';END IF;
 SELECT * INTO p FROM energy_policy WHERE id;
 IF p_ref='' THEN RETURN jsonb_build_object('config',p.config,'unlimited',p.unlimited,'version',p.version,'asOf',now());END IF;
 SELECT l.id,l.user_id INTO lid,uid FROM learner_observation_names n JOIN learners l ON l.id=n.learner_id WHERE 'u'||n.number=p_ref;
 IF lid IS NULL THEN RAISE EXCEPTION 'energy_not_found';END IF;
 SELECT id INTO aid FROM energy_accounts WHERE (uid IS NOT NULL AND user_id=uid) OR learner_id=lid ORDER BY user_id NULLS LAST LIMIT 1;
 RETURN jsonb_build_object('ref',p_ref,'userId',uid,'energy',CASE WHEN aid IS NOT NULL THEN energy_snapshot_for_v1(aid) END,'access',coalesce((SELECT to_jsonb(s)-'user_id' FROM account_access s WHERE user_id=uid),'{"banned":false,"reason":"","version":0}'::jsonb),'ledger',coalesce((SELECT jsonb_agg(x ORDER BY x.id DESC) FROM(SELECT id,kind,daily_delta AS "dailyDelta",bonus_delta AS "bonusDelta",note,created_at AS "createdAt" FROM energy_ledger WHERE account_id=aid ORDER BY id DESC OFFSET (p_page-1)*20 LIMIT 20)x),'[]'::jsonb),'invitations',coalesce((SELECT jsonb_agg(x ORDER BY x."createdAt" DESC) FROM(SELECT e.user_id AS "userId",u.name,e.state,e.points,e.created_at AS "createdAt" FROM energy_registrations e JOIN users u ON u.id=e.user_id WHERE e.inviter_id=uid ORDER BY e.created_at DESC OFFSET(p_page-1)*20 LIMIT 20)x),'[]'::jsonb),'asOf',now());
END $$;
CREATE FUNCTION console_energy_save_v1(p_version integer,p_config jsonb,p_unlimited boolean,p_key uuid,p_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
 PERFORM energy_refresh_v1(id) FROM energy_accounts;
 UPDATE energy_accounts SET recovered_at=now();
 IF p_unlimited<>old.unlimited THEN
  IF p_unlimited THEN UPDATE energy_policy SET previous_budget_mode=(SELECT mode FROM budget_policy WHERE id) WHERE id;UPDATE budget_policy SET mode='observe',version=version+1 WHERE id;
  ELSE UPDATE budget_policy SET mode=coalesce(old.previous_budget_mode,'enforce'),version=version+1 WHERE id;END IF;
 END IF;
 UPDATE energy_policy SET config=p_config,unlimited=p_unlimited,version=version+1 WHERE id;
 INSERT INTO console_audit(action,target,details) VALUES('energy.policy','site',jsonb_build_object('actor',session_user,'reason',p_reason,'before',to_jsonb(old)-'activated_at','after',payload));
 result:=console_energy_read_v1();INSERT INTO energy_admin_operations VALUES(p_key,payload,result,now());RETURN result;
END $$;
CREATE FUNCTION console_energy_account_v1(p_ref text,p_version integer,p_delta bigint,p_capacity integer,p_seconds integer,p_key uuid,p_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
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
 UPDATE energy_accounts SET bonus=bonus+p_delta,capacity_override=p_capacity,recovery_override=p_seconds,recovered_at=now(),version=version+1 WHERE id=aid;
 INSERT INTO energy_ledger(account_id,event_key,kind,bonus_delta,note) VALUES(aid,'admin:'||p_key::text,'adjustment',p_delta,p_reason);
 INSERT INTO console_audit(action,target,details) VALUES('energy.account',p_ref,jsonb_build_object('actor',session_user,'before',to_jsonb(a),'after',payload));
 result:=console_energy_read_v1(p_ref);INSERT INTO energy_admin_operations VALUES(p_key,payload,result,now());RETURN result;
END $$;
CREATE FUNCTION console_account_access_v1(p_ref text,p_version integer,p_banned boolean,p_key uuid,p_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid;payload jsonb;prior energy_admin_operations%ROWTYPE;s account_access%ROWTYPE;result jsonb;BEGIN
 payload:=jsonb_build_object('ref',p_ref,'version',p_version,'banned',p_banned,'reason',p_reason);
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-admin:'||p_key::text,0));SELECT * INTO prior FROM energy_admin_operations WHERE key=p_key;
 IF FOUND THEN IF prior.payload<>payload THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;RETURN prior.result;END IF;
 IF p_banned IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'invalid_account_access';END IF;
 SELECT l.user_id INTO uid FROM learner_observation_names n JOIN learners l ON l.id=n.learner_id WHERE 'u'||n.number=p_ref;
 IF uid IS NULL THEN RAISE EXCEPTION 'account_not_found';END IF;
 INSERT INTO account_access(user_id) VALUES(uid) ON CONFLICT DO NOTHING;SELECT * INTO s FROM account_access WHERE user_id=uid FOR UPDATE;
 IF s.version<>p_version THEN RAISE EXCEPTION 'account_version_conflict';END IF;
 UPDATE account_access SET banned=p_banned,reason=p_reason,version=version+1,updated_at=now() WHERE user_id=uid;
 IF p_banned THEN
  DELETE FROM revoked_account_sessions WHERE expires_at<=now();
  INSERT INTO revoked_account_sessions SELECT token_hash,user_id,expires_at FROM auth_sessions WHERE user_id=uid ON CONFLICT DO NOTHING;
  DELETE FROM auth_sessions WHERE user_id=uid;
  UPDATE jobs SET state=CASE WHEN state='queued' THEN 'cancelled'::job_state ELSE 'cancel_requested'::job_state END,cancel_reason='account_banned',updated_at=now() WHERE learner_id IN(SELECT id FROM learners WHERE user_id=uid) AND state IN('queued','running');
  UPDATE course_jobs SET state='cancelled',error='account_banned',updated_at=now() WHERE learner_id IN(SELECT id FROM learners WHERE user_id=uid) AND state IN('queued','running');
  UPDATE course_work_items SET state='cancelled',lease_token=NULL,error='account_banned' WHERE learner_id IN(SELECT id FROM learners WHERE user_id=uid) AND state IN('queued','running');
 END IF;
 INSERT INTO console_audit(action,target,details) VALUES('account.access',p_ref,jsonb_build_object('actor',session_user,'before',to_jsonb(s),'after',payload));
 result:=console_energy_read_v1(p_ref);INSERT INTO energy_admin_operations VALUES(p_key,payload,result,now());RETURN result;
END $$;
-- Initialize only balances and one-time gifts. Historical work is never charged.
DO $$ DECLARE l record;BEGIN FOR l IN SELECT id FROM learners LOOP PERFORM energy_ensure_v1(l.id);END LOOP;END $$;
-- All privileged entrypoints are explicitly granted using the established role boundaries.
DO $$ DECLARE f record;r record;BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND (p.proname LIKE 'energy_%' OR p.proname LIKE 'console_energy_%' OR p.proname IN('assert_user_access_v1','assert_learner_access_v1','assert_revoked_session_v1','console_account_access_v1')) LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'resolve_authenticated_learner(uuid)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION energy_read_v1(integer),energy_reserve_v1(text,text,bigint,boolean),energy_finish_v1(uuid,bigint,boolean),energy_confirm_v1(uuid,bigint),energy_unlimited_v1(),assert_learner_access_v1(uuid),assert_user_access_v1(uuid),assert_revoked_session_v1(text) TO %I',r.rolname);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'users','INSERT') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION energy_register_v1(uuid,uuid),energy_inviter_v1(text),assert_user_access_v1(uuid),assert_revoked_session_v1(text) TO %I',r.rolname);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_energy_read_v1(text,integer) TO %I',r.rolname);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_budget_v1(text,numeric,integer)','EXECUTE') LOOP
 EXECUTE format('GRANT EXECUTE ON FUNCTION console_energy_save_v1(integer,jsonb,boolean,uuid,text),console_energy_account_v1(text,integer,bigint,integer,integer,uuid,text),console_account_access_v1(text,integer,boolean,uuid,text) TO %I',r.rolname);END LOOP;
END $$;
