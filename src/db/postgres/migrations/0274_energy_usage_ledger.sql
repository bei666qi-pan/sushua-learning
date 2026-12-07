ALTER TABLE learning_batch_jobs ADD COLUMN energy_round integer,ADD COLUMN energy_policy jsonb;
-- User-facing metering is independent of supplier token receipts. Activation is
-- explicit after calibration; captured legacy requests are never repriced.
ALTER TABLE energy_policy ADD COLUMN usage_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN usage_config jsonb NOT NULL DEFAULT '{"chat":{"inputChars":{"units":10000,"points":1},"outputChars":{"units":3000,"points":1},"audioMs":{"units":60000,"points":0},"images":{"units":1,"points":0}},"document":{"inputChars":{"units":1500,"points":1},"outputChars":{"units":6000,"points":1},"audioMs":{"units":60000,"points":0},"images":{"units":1,"points":0}},"audio":{"inputChars":{"units":10000,"points":0},"outputChars":{"units":10000,"points":1},"audioMs":{"units":60000,"points":1},"images":{"units":1,"points":0}},"questions":{"inputChars":{"units":50000,"points":1},"outputChars":{"units":3000,"points":1},"audioMs":{"units":60000,"points":0},"images":{"units":1,"points":0}},"cards":{"inputChars":{"units":50000,"points":1},"outputChars":{"units":1500,"points":1},"audioMs":{"units":60000,"points":0},"images":{"units":1,"points":0}},"speech":{"inputChars":{"units":10000,"points":1},"outputChars":{"units":5000,"points":1},"audioMs":{"units":120000,"points":1},"images":{"units":1,"points":0}}}';
CREATE TABLE energy_usage_requests (
 request_id uuid PRIMARY KEY REFERENCES energy_requests(id),feature text NOT NULL,
 input_hash text NOT NULL CHECK(input_hash~'^[a-f0-9]{64}$'),rates jsonb NOT NULL,
 delivered boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE energy_usage_events (
 request_id uuid NOT NULL REFERENCES energy_usage_requests(request_id),event_key text NOT NULL CHECK(length(event_key) BETWEEN 1 AND 240),
 dimension text NOT NULL CHECK(dimension IN('inputChars','outputChars','audioMs','images')),
 quantity bigint NOT NULL CHECK(quantity BETWEEN 0 AND 86400000),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(request_id,event_key)
);
ALTER TABLE energy_usage_requests ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_usage_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE energy_usage_events ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_usage_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON energy_usage_requests,energy_usage_events FROM PUBLIC;

CREATE OR REPLACE FUNCTION energy_capture_policy_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 IF TG_OP='UPDATE' AND to_jsonb(NEW)->>'round_number' IS NOT DISTINCT FROM to_jsonb(OLD)->>'round_number' THEN RETURN NEW;END IF;
 INSERT INTO energy_policy_snapshots(source,resource_id,policy)
 SELECT TG_TABLE_NAME,NEW.id,jsonb_build_object('version',version,'config',config,'unlimited',unlimited)
  ||CASE WHEN usage_enabled THEN jsonb_build_object('usageVersion',2,'usageConfig',usage_config) ELSE '{}'::jsonb END
 FROM energy_policy WHERE id ON CONFLICT(source,resource_id) DO UPDATE SET policy=excluded.policy;RETURN NEW;
END $$;

CREATE FUNCTION energy_usage_cost_v2(p_totals jsonb,p_rates jsonb) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE dimension text;quantity numeric;units numeric;points numeric;numerator numeric:=0;denominator numeric:=1;BEGIN
 IF p_totals IS NULL OR jsonb_typeof(p_totals)<>'object' OR p_rates IS NULL OR jsonb_typeof(p_rates)<>'object' THEN RAISE EXCEPTION 'invalid_energy_usage';END IF;
 FOREACH dimension IN ARRAY ARRAY['inputChars','outputChars','audioMs','images'] LOOP
  IF p_totals->>dimension IS NULL OR p_totals->>dimension!~'^[0-9]+$' OR p_rates->dimension->>'units' IS NULL OR p_rates->dimension->>'units'!~'^[0-9]+$' OR p_rates->dimension->>'points' IS NULL OR p_rates->dimension->>'points'!~'^[0-9]+$' THEN RAISE EXCEPTION 'invalid_energy_usage';END IF;
  quantity:=(p_totals->>dimension)::numeric;units:=(p_rates->dimension->>'units')::numeric;points:=(p_rates->dimension->>'points')::numeric;
  IF quantity NOT BETWEEN 0 AND 86400000 OR units NOT BETWEEN 1 AND 86400000 OR points NOT BETWEEN 0 AND 1000000 THEN RAISE EXCEPTION 'invalid_energy_usage';END IF;
  numerator:=numerator*units+quantity*points*denominator;denominator:=denominator*units;
 END LOOP;
 -- Integer rational arithmetic avoids decimal division rounding above an integer.
 RETURN div(numerator+denominator-1,denominator)::bigint;
END $$;

CREATE OR REPLACE FUNCTION energy_usage_open_v2(p_key text,p_kind text,p_hash text,p_estimate jsonb,p_source text DEFAULT 'direct',p_resource uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;rid uuid;frozen jsonb;rates jsonb;estimated bigint;old_policy text;key text;existing energy_usage_requests%ROWTYPE;revision integer;owner_id uuid;BEGIN
 IF app_current_learner_id() IS NULL OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 180 OR p_hash IS NULL OR p_hash!~'^[a-f0-9]{64}$' OR p_kind NOT IN('chat','document','audio','questions','cards','speech') THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());
 SELECT data_revision INTO revision FROM energy_accounts WHERE id=aid FOR UPDATE;
 key:='usage:'||p_key||':'||revision::text;
 SELECT u.* INTO existing FROM energy_usage_requests u JOIN energy_requests r ON r.id=u.request_id WHERE r.account_id=aid AND r.request_key=key;
 IF FOUND THEN
  IF existing.input_hash<>p_hash OR existing.feature<>p_kind THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  RETURN jsonb_build_object('id',existing.request_id,'rates',existing.rates);
 END IF;
 IF p_source='direct' THEN
  SELECT jsonb_build_object('version',version,'config',config,'unlimited',unlimited,'usageConfig',usage_config) INTO frozen FROM energy_policy WHERE id AND usage_enabled;
 ELSE
  IF p_source='jobs' THEN SELECT learner_id INTO owner_id FROM jobs WHERE id=p_resource;
  ELSIF p_source='course_jobs' THEN SELECT learner_id INTO owner_id FROM course_jobs WHERE id=p_resource;
  ELSIF p_source='course_sessions' THEN SELECT learner_id INTO owner_id FROM course_sessions WHERE id=p_resource;
  ELSIF p_source='learning_preparations' THEN SELECT learner_id INTO owner_id FROM learning_preparations WHERE id=p_resource;
  ELSIF p_source='learning_batch_jobs' THEN SELECT learner_id INTO owner_id FROM jobs WHERE id=p_resource;
  ELSE RAISE EXCEPTION 'invalid_energy_work';END IF;
  IF owner_id IS DISTINCT FROM app_current_learner_id() THEN RAISE EXCEPTION 'energy_forbidden';END IF;
  IF p_source='learning_batch_jobs' THEN SELECT energy_policy INTO frozen FROM learning_batch_jobs WHERE job_id=p_resource AND energy_policy->>'usageVersion'='2';
  ELSE SELECT policy INTO frozen FROM energy_policy_snapshots WHERE source=p_source AND resource_id=p_resource AND policy->>'usageVersion'='2';END IF;
 END IF;
 IF frozen IS NULL THEN RETURN NULL;END IF;
 rates:=frozen->'usageConfig'->p_kind;estimated:=energy_usage_cost_v2(p_estimate,rates);
 old_policy:=current_setting('app.energy_policy',true);
 frozen:=jsonb_set(frozen,ARRAY['config','prices',p_kind],'{"units":1,"points":1}'::jsonb);
 PERFORM set_config('app.energy_policy',frozen::text,true);
 rid:=energy_reserve_v1(key,p_kind,estimated);
 PERFORM set_config('app.energy_policy',coalesce(old_policy,''),true);
 INSERT INTO energy_usage_requests(request_id,feature,input_hash,rates) VALUES(rid,p_kind,p_hash,rates);
 RETURN jsonb_build_object('id',rid,'rates',rates);
END $$;

CREATE FUNCTION energy_usage_record_v2(p_request uuid,p_events jsonb,p_delivered boolean,p_final boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;u energy_usage_requests%ROWTYPE;e jsonb;saved energy_usage_events%ROWTYPE;totals jsonb;cost bigint;BEGIN
 IF p_events IS NULL OR jsonb_typeof(p_events)<>'array' OR jsonb_array_length(p_events)>1000 OR p_delivered IS NULL OR p_final IS NULL THEN RAISE EXCEPTION 'invalid_energy_usage';END IF;
 SELECT e0.* INTO r FROM energy_requests e0 JOIN energy_accounts a ON a.id=e0.account_id WHERE e0.id=p_request AND a.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 PERFORM assert_learner_access_v1(app_current_learner_id());
 PERFORM 1 FROM energy_accounts WHERE id=r.account_id FOR UPDATE;
 SELECT * INTO STRICT r FROM energy_requests WHERE id=p_request FOR UPDATE;
 SELECT * INTO STRICT u FROM energy_usage_requests WHERE request_id=p_request FOR UPDATE;
 FOR e IN SELECT value FROM jsonb_array_elements(p_events) LOOP
  IF jsonb_typeof(e)<>'object' OR e->>'id' IS NULL OR length(e->>'id') NOT BETWEEN 1 AND 240 OR e->>'dimension' IS NULL OR e->>'dimension' NOT IN('inputChars','outputChars','audioMs','images') OR e->>'quantity' IS NULL OR e->>'quantity'!~'^[0-9]+$' OR (e->>'quantity')::numeric NOT BETWEEN 0 AND 86400000 THEN RAISE EXCEPTION 'invalid_energy_usage';END IF;
  SELECT * INTO saved FROM energy_usage_events WHERE request_id=p_request AND event_key=e->>'id';
  IF FOUND THEN
   IF saved.dimension<>e->>'dimension' OR saved.quantity<>(e->>'quantity')::bigint THEN RAISE EXCEPTION 'energy_usage_conflict';END IF;
  ELSE
   INSERT INTO energy_usage_events(request_id,event_key,dimension,quantity) VALUES(p_request,e->>'id',e->>'dimension',(e->>'quantity')::bigint);
  END IF;
 END LOOP;
 SELECT jsonb_build_object('inputChars',coalesce(sum(quantity) FILTER(WHERE dimension='inputChars'),0),'outputChars',coalesce(sum(quantity) FILTER(WHERE dimension='outputChars'),0),'audioMs',coalesce(sum(quantity) FILTER(WHERE dimension='audioMs'),0),'images',coalesce(sum(quantity) FILTER(WHERE dimension='images'),0)) INTO totals FROM energy_usage_events WHERE request_id=p_request;
 cost:=energy_usage_cost_v2(totals,u.rates);
 IF NOT (u.delivered OR p_delivered) THEN cost:=0;END IF;
 -- Reserve and settle atomically. An unfunded publication rolls back its events.
 BEGIN PERFORM energy_reserve_v1(r.request_key,r.kind,greatest(cost,r.delivered_quantity),true);
 EXCEPTION WHEN OTHERS THEN IF SQLERRM IN('energy_insufficient','energy_confirmation_required') THEN RAISE EXCEPTION USING MESSAGE=SQLERRM,DETAIL=totals::text;ELSE RAISE;END IF;END;
 PERFORM energy_finish_v1(p_request,cost,p_final);
 UPDATE energy_usage_requests SET delivered=delivered OR p_delivered WHERE request_id=p_request;
 RETURN jsonb_build_object('points',CASE WHEN r.unlimited THEN 0 ELSE cost END,'usage',totals);
END $$;

REVOKE ALL ON FUNCTION energy_usage_cost_v2(jsonb,jsonb),energy_usage_open_v2(text,text,text,jsonb,text,uuid),energy_usage_record_v2(uuid,jsonb,boolean,boolean) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_direct_begin_v1(text,text,text,bigint)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_usage_open_v2(text,text,text,jsonb,text,uuid),energy_usage_record_v2(uuid,jsonb,boolean,boolean) TO %I',r.rolname);
 END LOOP;
END $$;
