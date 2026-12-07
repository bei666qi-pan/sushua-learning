CREATE TABLE energy_usage_audio_ranges(request_id uuid NOT NULL REFERENCES energy_usage_requests(request_id),media_key text NOT NULL,ranges int8multirange NOT NULL DEFAULT '{}',PRIMARY KEY(request_id,media_key));
ALTER TABLE energy_usage_audio_ranges ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_usage_audio_ranges FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_usage_audio_ranges FROM PUBLIC;
CREATE FUNCTION energy_usage_audio_v2(p_request uuid,p_media text,p_start bigint,p_end bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;prior int8multirange;next int8multirange;delta bigint;BEGIN
 IF length(p_media) NOT BETWEEN 1 AND 180 OR p_start<0 OR p_end<=p_start OR p_end>86400000 THEN RAISE EXCEPTION 'invalid_energy_usage';END IF;
 SELECT a.id INTO aid FROM energy_accounts a JOIN energy_requests r ON r.account_id=a.id JOIN energy_usage_requests u ON u.request_id=r.id WHERE r.id=p_request AND a.learner_id=app_current_learner_id();IF aid IS NULL THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 PERFORM 1 FROM energy_accounts WHERE id=aid FOR UPDATE;
 INSERT INTO energy_usage_audio_ranges(request_id,media_key) VALUES(p_request,p_media) ON CONFLICT DO NOTHING;
 SELECT ranges INTO prior FROM energy_usage_audio_ranges WHERE request_id=p_request AND media_key=p_media FOR UPDATE;
 next:=prior+int8multirange(int8range(p_start,p_end,'[)'));
 SELECT coalesce(sum(upper(r)-lower(r)),0) INTO delta FROM unnest(next-prior) r;
 IF delta=0 THEN RETURN;END IF;
 PERFORM energy_usage_record_v2(p_request,jsonb_build_array(jsonb_build_object('id','audio:'||encode(sha256(convert_to(p_media||prior::text||next::text,'UTF8')),'hex'),'dimension','audioMs','quantity',delta)),true,false);
 UPDATE energy_usage_audio_ranges SET ranges=next WHERE request_id=p_request AND media_key=p_media;
END $$;
REVOKE ALL ON FUNCTION energy_usage_audio_v2(uuid,text,bigint,bigint) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_usage_audio_v2(uuid,text,bigint,bigint) TO %I',r.rolname);END LOOP;END $$;
