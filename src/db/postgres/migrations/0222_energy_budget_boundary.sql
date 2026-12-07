-- Reuse the existing observe ledger; keep all receipts and threshold events.
CREATE OR REPLACE FUNCTION budget_threshold_exceeded_v1(p_source text,p_scope text,p_reservation text,p_observed numeric,p_limit numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE policy_mode text;BEGIN
 SELECT mode INTO policy_mode FROM budget_policy WHERE id FOR SHARE;
 IF policy_mode IS NULL THEN RAISE EXCEPTION 'model_budget_not_configured';END IF;
 IF p_observed<=p_limit THEN RETURN false;END IF;
 IF policy_mode='enforce' AND NOT energy_unlimited_v1() AND coalesce(current_setting('app.energy_unlimited',true),'false')<>'true' THEN RETURN true;END IF;
 INSERT INTO budget_threshold_events(source,scope_key,reservation_key,observed,threshold) VALUES(p_source,p_scope,p_reservation,p_observed,p_limit) ON CONFLICT DO NOTHING;RETURN false;
END $$;
ALTER FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) RENAME TO reserve_model_budget_before_energy_v2;
CREATE FUNCTION reserve_model_budget_v2(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text,p_hash text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE old text;result uuid;BEGIN
 PERFORM assert_learner_access_v1((SELECT learner_id FROM jobs WHERE id=p_job));
 old:=current_setting('app.energy_unlimited',true);
 PERFORM set_config('app.energy_unlimited',coalesce((SELECT r.unlimited::text FROM energy_work_links w JOIN energy_requests r ON r.id=w.request_id WHERE w.source='job' AND w.resource_id=p_job),'false'),true);
 result:=reserve_model_budget_before_energy_v2(p_job,p_attempt,p_id,p_provider,p_model,p_task,p_hash);
 PERFORM set_config('app.energy_unlimited',coalesce(old,'false'),true);RETURN result;
END $$;
ALTER FUNCTION reserve_document_parse_v1(uuid,integer,uuid,text,text,integer) RENAME TO reserve_document_parse_before_energy_v1;
CREATE FUNCTION reserve_document_parse_v1(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_product text,p_pages integer) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE old text;result uuid;BEGIN
 PERFORM assert_learner_access_v1((SELECT learner_id FROM jobs WHERE id=p_job));
 old:=current_setting('app.energy_unlimited',true);
 PERFORM set_config('app.energy_unlimited',coalesce((SELECT r.unlimited::text FROM energy_work_links w JOIN energy_requests r ON r.id=w.request_id WHERE w.source='job' AND w.resource_id=p_job),'false'),true);
 result:=reserve_document_parse_before_energy_v1(p_job,p_attempt,p_id,p_provider,p_product,p_pages);
 PERFORM set_config('app.energy_unlimited',coalesce(old,'false'),true);RETURN result;
END $$;
REVOKE ALL ON FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text),reserve_document_parse_v1(uuid,integer,uuid,text,text,integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'reserve_model_budget_before_energy_v2(uuid,integer,uuid,text,text,text,text)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION reserve_model_budget_v2(uuid,integer,uuid,text,text,text,text) TO %I',r.rolname);END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'reserve_document_parse_before_energy_v1(uuid,integer,uuid,text,text,integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION reserve_document_parse_v1(uuid,integer,uuid,text,text,integer) TO %I',r.rolname);END LOOP;
END $$;
-- Daily admission is a usage cap; the simultaneous-job cap stays in force.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('dispatch_course_links_v1()'::regprocedure);
 IF position('IF n>=30 OR active>=3' IN definition)>0 THEN
  definition:=replace(definition,'IF n>=30 OR active>=3','IF (NOT energy_unlimited_v1() AND n>=30) OR active>=3');EXECUTE definition;
 ELSE RAISE EXCEPTION 'energy_link_admission_not_updated';END IF;
END $$;
