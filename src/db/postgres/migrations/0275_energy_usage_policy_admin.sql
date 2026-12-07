CREATE FUNCTION console_energy_usage_read_v2() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('version',version,'enabled',usage_enabled,'config',usage_config) FROM energy_policy WHERE id
$$;
CREATE FUNCTION console_energy_usage_save_v2(p_version integer,p_config jsonb,p_enabled boolean,p_key uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE before energy_policy%ROWTYPE;prior energy_admin_operations%ROWTYPE;payload jsonb;result jsonb;feature text;dimension text;rates jsonb;rate jsonb;paid boolean;BEGIN
 IF p_version IS NULL OR p_version<0 OR p_key IS NULL OR p_enabled IS NULL OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 1 AND 500 OR p_config IS NULL OR jsonb_typeof(p_config)<>'object' THEN RAISE EXCEPTION 'invalid_energy_usage_policy';END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p_config))<>6 OR NOT p_config ?& ARRAY['chat','document','audio','questions','cards','speech'] THEN RAISE EXCEPTION 'invalid_energy_usage_policy';END IF;
 FOREACH feature IN ARRAY ARRAY['chat','document','audio','questions','cards','speech'] LOOP
  rates:=p_config->feature;paid:=false;
  IF rates IS NULL OR jsonb_typeof(rates)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(rates))<>4 OR NOT rates ?& ARRAY['inputChars','outputChars','audioMs','images'] THEN RAISE EXCEPTION 'invalid_energy_usage_policy';END IF;
  FOREACH dimension IN ARRAY ARRAY['inputChars','outputChars','audioMs','images'] LOOP
   rate:=rates->dimension;
   IF rate IS NULL OR jsonb_typeof(rate)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(rate))<>2 OR NOT rate ?& ARRAY['units','points'] THEN RAISE EXCEPTION 'invalid_energy_usage_policy';END IF;
   IF rate->>'points'~'^[0-9]+$' AND (rate->>'points')::numeric>0 THEN paid:=true;END IF;
  END LOOP;
  PERFORM energy_usage_cost_v2('{"inputChars":0,"outputChars":0,"audioMs":0,"images":0}',rates);
  IF NOT paid THEN RAISE EXCEPTION 'invalid_energy_usage_policy';END IF;
 END LOOP;
 payload:=jsonb_build_object('kind','usage-policy','version',p_version,'config',p_config,'enabled',p_enabled,'reason',p_reason);
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-admin:'||p_key::text,0));
 SELECT * INTO prior FROM energy_admin_operations WHERE key=p_key;
 IF FOUND THEN IF prior.payload<>payload THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;RETURN prior.result;END IF;
 SELECT * INTO STRICT before FROM energy_policy WHERE id FOR UPDATE;
 IF before.version<>p_version THEN RAISE EXCEPTION 'energy_version_conflict';END IF;
 UPDATE energy_policy SET usage_config=p_config,usage_enabled=p_enabled,version=version+1 WHERE id;
 INSERT INTO console_audit(action,target,details) VALUES('energy.usage-policy','site',jsonb_build_object('actor',session_user,'reason',p_reason,'before',jsonb_build_object('enabled',before.usage_enabled,'config',before.usage_config),'after',payload));
 result:=console_energy_usage_read_v2();INSERT INTO energy_admin_operations VALUES(p_key,payload,result,now());RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_energy_usage_read_v2(),console_energy_usage_save_v2(integer,jsonb,boolean,uuid,text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_energy_read_v1(text,integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_energy_usage_read_v2() TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_energy_save_v1(integer,jsonb,boolean,uuid,text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_energy_usage_save_v2(integer,jsonb,boolean,uuid,text) TO %I',r.rolname);
 END LOOP;
END $$;
