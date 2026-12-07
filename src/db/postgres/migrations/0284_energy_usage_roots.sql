-- Propagate the price and identity only at creation of explicit causal children.
-- No historical parent is inferred by matching a document after the fact.
CREATE OR REPLACE FUNCTION energy_usage_capture_root_v2() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE parent_source text;parent_id uuid;parent_policy jsonb;root jsonb;document_id uuid;kind text;row_data jsonb:=to_jsonb(NEW);BEGIN
 IF TG_TABLE_NAME='learning_preparations' AND (row_data->>'round_number')::integer=0 AND NOT EXISTS(SELECT 1 FROM course_note_sections WHERE document_version_id=(row_data->>'document_version_id')::uuid) AND NOT EXISTS(SELECT 1 FROM energy_included_sources WHERE document_version_id=(row_data->>'document_version_id')::uuid) THEN parent_source:='document_versions';parent_id:=(row_data->>'document_version_id')::uuid;
 ELSIF TG_TABLE_NAME='course_jobs' AND (row_data->'input')->>'mode'='material-summary' AND (row_data->'input')->>'usageParentDocument'=(row_data->'input')->>'documentVersionId' THEN parent_source:='document_versions';parent_id:=((row_data->'input')->>'documentVersionId')::uuid;
 ELSIF TG_TABLE_NAME='course_sessions' THEN
  IF row_data->>'source_document_id' IS NOT NULL THEN parent_source:='document_versions';parent_id:=(row_data->>'source_document_id')::uuid;
  ELSE SELECT 'course_jobs',job_id INTO parent_source,parent_id FROM course_link_episodes WHERE id=NEW.id;END IF;
 ELSE RETURN NEW;END IF;
 IF parent_id IS NULL THEN RETURN NEW;END IF;
 SELECT policy INTO parent_policy FROM energy_policy_snapshots WHERE source=parent_source AND resource_id=parent_id;
 IF parent_policy->>'usageVersion' IS DISTINCT FROM '2' THEN
  UPDATE energy_policy_snapshots SET policy=policy-'usageVersion'-'usageConfig' WHERE source=TG_TABLE_NAME AND resource_id=NEW.id;RETURN NEW;
 END IF;
 root:=parent_policy->'usageRoot';
 IF root IS NULL THEN
  IF parent_source='document_versions' THEN
   SELECT CASE WHEN mime_type LIKE 'audio/%' OR mime_type LIKE 'video/%' THEN 'audio' ELSE 'document' END INTO kind FROM source_assets sa WHERE sa.document_version_id=parent_id AND sa.kind='original' LIMIT 1;
  ELSE kind:='audio';END IF;
  root:=jsonb_build_object('key',parent_source||':'||parent_id::text,'feature',coalesce(kind,'document'));
 END IF;
 UPDATE energy_policy_snapshots SET policy=parent_policy||jsonb_build_object('usageRoot',root) WHERE source=TG_TABLE_NAME AND resource_id=NEW.id;
 RETURN NEW;
END $$;
-- Trigger names run after energy_request_policy in PostgreSQL's alphabetical order.
CREATE TRIGGER energy_usage_root AFTER INSERT ON learning_preparations FOR EACH ROW EXECUTE FUNCTION energy_usage_capture_root_v2();
CREATE TRIGGER energy_usage_root AFTER INSERT ON course_jobs FOR EACH ROW EXECUTE FUNCTION energy_usage_capture_root_v2();
CREATE TRIGGER energy_usage_root AFTER INSERT ON course_sessions FOR EACH ROW EXECUTE FUNCTION energy_usage_capture_root_v2();
CREATE FUNCTION energy_usage_root_open_v2(p_key text,p_kind text,p_hash text,p_source text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE frozen jsonb;root jsonb;result jsonb;BEGIN
 IF p_source='learning_batch_jobs' THEN SELECT energy_policy INTO frozen FROM learning_batch_jobs WHERE job_id=p_id;
 ELSE SELECT policy INTO frozen FROM energy_policy_snapshots WHERE source=p_source AND resource_id=p_id;END IF;
 root:=frozen->'usageRoot';
 IF root IS NOT NULL THEN p_key:=root->>'key';p_kind:=root->>'feature';p_hash:=encode(sha256(convert_to(p_key,'UTF8')),'hex');END IF;
 result:=energy_usage_open_v2(p_key,p_kind,p_hash,'{"inputChars":0,"outputChars":0,"audioMs":0,"images":0}',p_source,p_id);
 RETURN result||jsonb_build_object('inputIncluded',root IS NOT NULL);
END $$;
CREATE OR REPLACE FUNCTION energy_usage_job_open_v2(p_job uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE;link learning_batch_jobs%ROWTYPE;key text;source text:='jobs';resource uuid:=p_job;kind text;frozen jsonb;included uuid;BEGIN
 SELECT * INTO STRICT j FROM jobs WHERE id=p_job AND learner_id=app_current_learner_id();
 IF j.type::text='question.generate' THEN
  kind:='questions';SELECT * INTO link FROM learning_batch_jobs WHERE job_id=j.id;
  IF FOUND THEN
   IF link.energy_round IS NULL OR link.energy_policy->>'usageVersion' IS DISTINCT FROM '2' THEN RETURN NULL;END IF;
   key:='preparation:'||link.preparation_id::text||':'||link.energy_round::text;source:='learning_batch_jobs';
  END IF;
 ELSIF j.type::text='flashcards.generate' THEN kind:='cards';
 ELSIF j.type::text='question.variant' THEN kind:='questions';
 ELSIF j.type::text IN('learning.assist','explanation.generate','question.validate') THEN kind:='chat';
 ELSIF j.type::text='document.parse' THEN
  -- Parent-owned synthetic transcripts have no separate user input or price.
  SELECT request_id INTO included FROM energy_included_sources WHERE document_version_id=j.resource_id;
  IF included IS NOT NULL THEN IF EXISTS(SELECT 1 FROM energy_usage_requests WHERE request_id=included) THEN RETURN jsonb_build_object('id',included,'inputIncluded',true);ELSE RETURN NULL;END IF;END IF;
  IF EXISTS(SELECT 1 FROM course_note_sections WHERE document_version_id=j.resource_id) THEN RETURN NULL;END IF;
  SELECT CASE WHEN mime_type LIKE 'audio/%' OR mime_type LIKE 'video/%' THEN 'audio' ELSE 'document' END INTO kind FROM source_assets sa WHERE sa.document_version_id=j.resource_id AND sa.kind='original' LIMIT 1;
  key:='document_versions:'||j.resource_id::text;
  -- Ownership is checked on the job; the document's creation snapshot freezes the request.
  SELECT s.policy INTO frozen FROM energy_policy_snapshots s WHERE s.source='document_versions' AND resource_id=j.resource_id;
  IF frozen->>'usageVersion' IS DISTINCT FROM '2' THEN RETURN NULL;END IF;
  UPDATE energy_policy_snapshots SET policy=frozen WHERE energy_policy_snapshots.source='jobs' AND resource_id=j.id;
 ELSE RETURN NULL;END IF;
 key:=coalesce(key,'job:'||j.id::text);
 RETURN energy_usage_root_open_v2(key,kind,encode(sha256(convert_to(key,'UTF8')),'hex'),source,resource);
END $$;
-- A work item always inherits its session's snapshot, not today's configuration.
CREATE FUNCTION energy_usage_session_open_v2(p_work uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w course_work_items%ROWTYPE;BEGIN
 SELECT * INTO STRICT w FROM course_work_items WHERE id=p_work AND learner_id=app_current_learner_id();
 RETURN energy_usage_root_open_v2('course_sessions:'||w.session_id::text,'audio',encode(sha256(convert_to(w.session_id::text,'UTF8')),'hex'),'course_sessions',w.session_id);
END $$;
-- Work links use the same authorized account and terminal settlement hook.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_usage_link_v2(uuid,text,uuid)'::regprocedure);
 definition:=replace(definition,'ELSE RAISE EXCEPTION ''invalid_energy_work'';END IF;','ELSIF p_source=''work'' THEN SELECT learner_id INTO owner_id FROM course_work_items WHERE id=p_id; ELSE RAISE EXCEPTION ''invalid_energy_work'';END IF;');
 EXECUTE definition;
END $$;
REVOKE ALL ON FUNCTION energy_usage_capture_root_v2(),energy_usage_root_open_v2(text,text,text,text,uuid),energy_usage_session_open_v2(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_usage_root_open_v2(text,text,text,text,uuid),energy_usage_session_open_v2(uuid) TO %I',r.rolname);END LOOP;END $$;
