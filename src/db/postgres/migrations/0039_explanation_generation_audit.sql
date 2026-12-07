CREATE OR REPLACE FUNCTION start_explanation_generation_audit_v1(p_job_id uuid,p_expected_attempt integer,p_generation_id uuid,p_provider text,p_model text,p_prompt_version text,p_input_hash text,p_settings jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; g ai_generations%ROWTYPE; created boolean:=false;
BEGIN
  IF p_expected_attempt NOT BETWEEN 1 AND 10 OR substring(p_generation_id::text FROM 15 FOR 1)<>'7' OR p_provider IS NULL OR length(p_provider) NOT BETWEEN 1 AND 120 OR p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 240 OR p_prompt_version IS NULL OR length(p_prompt_version) NOT BETWEEN 1 AND 120 OR p_input_hash !~ '^[0-9a-f]{64}$' OR p_settings IS NULL OR jsonb_typeof(p_settings)<>'object' OR octet_length(p_settings::text)>4096
    OR COALESCE(p_settings->>'strictGrounding','')<>'true'
    OR COALESCE(p_settings->>'mode','') NOT IN ('hint','concise','step_by_step','distractors','simpler','example','mnemonic')
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_settings) AS key WHERE key NOT IN ('strictGrounding','mode','maxSourceCharacters'))
    OR (p_settings ? 'maxSourceCharacters' AND NOT CASE WHEN COALESCE(p_settings->>'maxSourceCharacters','') ~ '^[1-9][0-9]*$' THEN (p_settings->>'maxSourceCharacters')::numeric BETWEEN 1 AND 20000 ELSE false END)
  THEN RAISE EXCEPTION 'invalid_explanation_generation_audit' USING ERRCODE='P0001'; END IF;
  SELECT * INTO j FROM jobs WHERE id=p_job_id AND type='explanation.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND OR j.learner_id IS NULL OR j.attempt<>p_expected_attempt THEN RAISE EXCEPTION 'explanation_generation_job_not_found' USING ERRCODE='P0001'; END IF;
  INSERT INTO ai_generations(id,workspace_id,job_id,job_attempt,task_type,provider,model,prompt_version,input_hash,settings,status,started_at)
    VALUES(p_generation_id,j.workspace_id,j.id,p_expected_attempt,'explanation.generate',p_provider,p_model,p_prompt_version,p_input_hash,p_settings,'running',clock_timestamp()) ON CONFLICT(id) DO NOTHING RETURNING id INTO g.id;
  created:=FOUND;
  SELECT * INTO g FROM ai_generations WHERE id=p_generation_id FOR UPDATE;
  IF NOT FOUND OR g.workspace_id<>j.workspace_id OR g.job_id<>j.id OR g.task_type<>'explanation.generate' OR g.provider<>p_provider OR g.model<>p_model OR g.prompt_version<>p_prompt_version OR g.input_hash<>p_input_hash OR g.settings<>p_settings OR g.status<>'running' THEN RAISE EXCEPTION 'explanation_generation_audit_conflict' USING ERRCODE='P0001'; END IF;
  IF g.job_attempt<>p_expected_attempt THEN UPDATE ai_generations SET job_attempt=p_expected_attempt WHERE id=g.id; g.job_attempt:=p_expected_attempt; END IF;
  RETURN jsonb_build_object('status',CASE WHEN created THEN 'started' ELSE 'replayed' END,'generationId',g.id,'jobId',j.id,'workspaceId',j.workspace_id,'learnerId',j.learner_id,'attempt',g.job_attempt);
END; $$;
REVOKE ALL ON FUNCTION start_explanation_generation_audit_v1(uuid,integer,uuid,text,text,text,text,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION finish_explanation_generation_audit_v1(p_job_id uuid,p_expected_attempt integer,p_generation_id uuid,p_usage_id uuid,p_status text,p_schema_valid boolean,p_grounded boolean,p_input_tokens integer,p_cached_tokens integer,p_output_tokens integer,p_cost numeric,p_currency text,p_latency_ms integer,p_provider_request_id text,p_error_code text,p_unit_rates jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; g ai_generations%ROWTYPE; completed boolean:=false;
BEGIN
  IF p_expected_attempt NOT BETWEEN 1 AND 10 OR substring(p_generation_id::text FROM 15 FOR 1)<>'7' OR substring(p_usage_id::text FROM 15 FOR 1)<>'7' OR p_status NOT IN ('succeeded','failed','cancelled') OR p_input_tokens<0 OR p_cached_tokens<0 OR p_output_tokens<0 OR p_cost<0 OR p_currency !~ '^[A-Z]{3}$' OR p_latency_ms<0 OR (p_provider_request_id IS NOT NULL AND length(p_provider_request_id) NOT BETWEEN 1 AND 500) OR (p_error_code IS NOT NULL AND p_error_code !~ '^[a-z][a-z0-9_.-]{0,119}$') OR p_unit_rates IS NULL OR jsonb_typeof(p_unit_rates)<>'object' OR octet_length(p_unit_rates::text)>2048 OR (p_status='succeeded' AND (p_schema_valid IS NOT TRUE OR p_grounded IS NOT TRUE OR p_error_code IS NOT NULL)) THEN RAISE EXCEPTION 'invalid_explanation_generation_audit_finish' USING ERRCODE='P0001'; END IF;
  SELECT * INTO j FROM jobs WHERE id=p_job_id AND type='explanation.generate' AND state='running' FOR UPDATE;
  IF NOT FOUND OR j.learner_id IS NULL OR j.attempt<>p_expected_attempt THEN RAISE EXCEPTION 'explanation_generation_job_not_found' USING ERRCODE='P0001'; END IF;
  SELECT * INTO g FROM ai_generations WHERE id=p_generation_id AND workspace_id=j.workspace_id AND job_id=j.id AND job_attempt=p_expected_attempt AND task_type='explanation.generate' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'explanation_generation_audit_not_found' USING ERRCODE='P0001'; END IF;
  IF g.status='running' THEN
    UPDATE ai_generations SET status=p_status::ai_generation_status,schema_valid=p_schema_valid,grounded=p_grounded,input_tokens=p_input_tokens,cached_tokens=p_cached_tokens,output_tokens=p_output_tokens,cost=p_cost,currency=p_currency,latency_ms=p_latency_ms,provider_request_id=p_provider_request_id,error_code=p_error_code,finished_at=clock_timestamp() WHERE id=g.id;
    INSERT INTO ai_usage(id,workspace_id,learner_id,generation_id,provider,model,task_type,input_tokens,cached_tokens,output_tokens,unit_rates,cost,currency,occurred_at) VALUES(p_usage_id,j.workspace_id,j.learner_id,g.id,g.provider,g.model,'explanation.generate',p_input_tokens,p_cached_tokens,p_output_tokens,p_unit_rates,p_cost,p_currency,clock_timestamp()) ON CONFLICT(workspace_id,generation_id) DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION 'explanation_generation_usage_conflict' USING ERRCODE='P0001'; END IF;
    completed:=true;
  ELSIF g.status IS NOT DISTINCT FROM p_status::ai_generation_status AND g.schema_valid IS NOT DISTINCT FROM p_schema_valid AND g.grounded IS NOT DISTINCT FROM p_grounded AND g.input_tokens IS NOT DISTINCT FROM p_input_tokens AND g.cached_tokens IS NOT DISTINCT FROM p_cached_tokens AND g.output_tokens IS NOT DISTINCT FROM p_output_tokens AND g.cost IS NOT DISTINCT FROM p_cost AND g.currency IS NOT DISTINCT FROM p_currency AND g.latency_ms IS NOT DISTINCT FROM p_latency_ms AND g.provider_request_id IS NOT DISTINCT FROM p_provider_request_id AND g.error_code IS NOT DISTINCT FROM p_error_code AND EXISTS(SELECT 1 FROM ai_usage u WHERE u.workspace_id=j.workspace_id AND u.generation_id=g.id AND u.id=p_usage_id AND u.learner_id IS NOT DISTINCT FROM j.learner_id AND u.input_tokens=p_input_tokens AND u.cached_tokens=p_cached_tokens AND u.output_tokens=p_output_tokens AND u.cost=p_cost AND u.currency=p_currency AND u.unit_rates=p_unit_rates) THEN
    completed:=false;
  ELSE RAISE EXCEPTION 'explanation_generation_audit_conflict' USING ERRCODE='P0001'; END IF;
  RETURN jsonb_build_object('status',CASE WHEN completed THEN 'completed' ELSE 'replayed' END,'generationId',g.id,'jobId',j.id,'workspaceId',j.workspace_id,'learnerId',j.learner_id,'attempt',j.attempt);
END; $$;
REVOKE ALL ON FUNCTION finish_explanation_generation_audit_v1(uuid,integer,uuid,uuid,text,boolean,boolean,integer,integer,integer,numeric,text,integer,text,text,jsonb) FROM PUBLIC;
