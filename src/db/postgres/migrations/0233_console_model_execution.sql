-- Model settings share the existing budget policy and reservation snapshot.
ALTER TABLE ai_model_budget_policies ADD COLUMN execution_options jsonb NOT NULL DEFAULT '{}', ADD COLUMN version integer NOT NULL DEFAULT 0;
ALTER TABLE ai_budget_reservations ADD COLUMN execution_options jsonb NOT NULL DEFAULT '{}';
UPDATE ai_model_budget_policies SET execution_options='{"thinking":"enabled","effort":"low"}'
 WHERE provider='volcano' AND model ~* '^deepseek-v4[.-]1-flash(-|$)';
CREATE FUNCTION snapshot_model_execution_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT execution_options INTO NEW.execution_options FROM ai_model_budget_policies
   WHERE provider=NEW.provider AND model=NEW.model AND task_type=NEW.task_type FOR SHARE;
  NEW.execution_options:=coalesce(NEW.execution_options,'{}');
 ELSIF NEW.execution_options IS DISTINCT FROM OLD.execution_options THEN RAISE EXCEPTION 'model_execution_immutable'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION snapshot_model_execution_v1() FROM PUBLIC;
CREATE TRIGGER snapshot_model_execution BEFORE INSERT OR UPDATE OF execution_options ON ai_budget_reservations FOR EACH ROW EXECUTE FUNCTION snapshot_model_execution_v1();
CREATE OR REPLACE FUNCTION load_model_budget_policy_v2(p_job uuid,p_attempt integer,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE policy jsonb; bound_hash text; options jsonb;
BEGIN
 policy:=load_model_budget_policy_v1(p_job,p_attempt,p_id);
 SELECT input_hash,execution_options INTO bound_hash,options FROM ai_budget_reservations WHERE id=p_id;
 IF bound_hash IS NULL THEN RAISE EXCEPTION 'model_budget_input_unavailable'; END IF;
 RETURN policy||jsonb_build_object('inputHash',bound_hash,'executionOptions',options);
END $$;
CREATE FUNCTION console_model_execution_read_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('provider',provider,'model',model,'taskType',task_type,
  'maxOutputTokens',max_output_tokens,'thinking',coalesce(execution_options->>'thinking','default'),'effort',coalesce(execution_options->>'effort','low'),
  'supportsReasoning',provider='volcano' AND model ~* '^deepseek-v4[.-]1-flash(-|$)','version',version) ORDER BY provider,model,task_type),'[]'))
 FROM ai_model_budget_policies WHERE enabled;
$$;
CREATE FUNCTION console_model_execution_save_v1(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE old ai_model_budget_policies%ROWTYPE; options jsonb; supported boolean;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR NOT p ?& ARRAY['provider','model','taskType','maxOutputTokens','thinking','effort','version']
  OR p-ARRAY['provider','model','taskType','maxOutputTokens','thinking','effort','version']<>'{}'
  OR jsonb_typeof(p->'maxOutputTokens')<>'number' OR (p->>'maxOutputTokens') !~ '^[0-9]+$' OR (p->>'maxOutputTokens')::numeric NOT BETWEEN 256 AND 131072
  OR jsonb_typeof(p->'thinking') IS DISTINCT FROM 'string' OR jsonb_typeof(p->'effort') IS DISTINCT FROM 'string'
  OR p->>'thinking' NOT IN ('default','enabled','disabled') OR p->>'effort' NOT IN ('low','high','max')
  OR jsonb_typeof(p->'version')<>'number' OR (p->>'version') !~ '^[0-9]+$' THEN RAISE EXCEPTION 'invalid_model_execution'; END IF;
 SELECT * INTO old FROM ai_model_budget_policies WHERE provider=p->>'provider' AND model=p->>'model' AND task_type=p->>'taskType' AND enabled FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'model_policy_not_found'; END IF;
 IF old.version<>(p->>'version')::integer THEN RAISE EXCEPTION 'model_policy_conflict'; END IF;
 supported:=old.provider='volcano' AND old.model ~* '^deepseek-v4[.-]1-flash(-|$)';
 IF NOT supported AND p->>'thinking'<>'default' THEN RAISE EXCEPTION 'invalid_model_thinking'; END IF;
 options:=CASE WHEN supported THEN jsonb_build_object('thinking',p->>'thinking','effort',p->>'effort') ELSE '{}' END;
 UPDATE ai_model_budget_policies SET max_output_tokens=(p->>'maxOutputTokens')::integer,execution_options=options,version=version+1
  WHERE provider=old.provider AND model=old.model AND task_type=old.task_type;
 INSERT INTO console_audit(action,target,details) VALUES('model.execution',old.provider||'/'||old.model||'/'||old.task_type,
  jsonb_build_object('before',jsonb_build_object('maxOutputTokens',old.max_output_tokens,'options',old.execution_options),'after',p,'actor',session_user));
 RETURN console_model_execution_read_v1();
END $$;
REVOKE ALL ON FUNCTION console_model_execution_read_v1(),console_model_execution_save_v1(jsonb) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_model_execution_read_v1() TO %I',r.rolname); END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_budget_v1(text,numeric,integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION console_model_execution_save_v1(jsonb) TO %I',r.rolname); END LOOP;
END $$;
