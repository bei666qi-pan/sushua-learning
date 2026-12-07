-- Derived, version-bound passages. Text is never sent until the owner's AI grant
-- and current document/access state have been checked by the worker.
CREATE TABLE library_embedding_chunks(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,document_version_id uuid NOT NULL,block_id uuid NOT NULL,
 profile text NOT NULL DEFAULT 'doubao-embedding-vision-251215:1024:v1' CHECK(profile='doubao-embedding-vision-251215:1024:v1'),
 start_character integer NOT NULL CHECK(start_character>=0),text_content text NOT NULL CHECK(length(text_content) BETWEEN 1 AND 1800),
 source_hash text NOT NULL,input_hash text NOT NULL,embedding vector(1024),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN('queued','running','ready','unknown','failed')),
 attempts integer NOT NULL DEFAULT 0,run_after timestamptz NOT NULL DEFAULT now(),lease_token uuid,lease_until timestamptz,call_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,document_version_id,block_id) REFERENCES blocks(workspace_id,document_version_id,id) ON DELETE CASCADE,
 UNIQUE(block_id,profile,start_character),CHECK((state='ready')=(embedding IS NOT NULL))
);
CREATE INDEX library_embedding_queue ON library_embedding_chunks(run_after,created_at) WHERE state IN('queued','running');
CREATE INDEX library_embedding_scope ON library_embedding_chunks(workspace_id,document_version_id,block_id);
CREATE INDEX library_embedding_cosine ON library_embedding_chunks USING hnsw(embedding vector_cosine_ops) WHERE state='ready';

CREATE TABLE library_embedding_calls(
 id uuid PRIMARY KEY,workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,learner_id uuid NOT NULL REFERENCES learners(id),
 kind text NOT NULL CHECK(kind IN('index','query')),profile text NOT NULL,input_hash text NOT NULL,input_characters integer NOT NULL CHECK(input_characters>0),
 energy_request_id uuid REFERENCES energy_requests(id),resource_id uuid NOT NULL,
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN('reserved','succeeded','rejected','unknown')),
 usage jsonb,error_code text,created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz
);
CREATE INDEX library_embedding_call_budget ON library_embedding_calls(created_at,kind);
CREATE INDEX library_embedding_call_learner ON library_embedding_calls(learner_id,created_at);
ALTER TABLE library_embedding_chunks ADD CONSTRAINT library_embedding_call_fk FOREIGN KEY(call_id) REFERENCES library_embedding_calls(id) ON DELETE SET NULL;
ALTER TABLE library_embedding_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_embedding_chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY embedding_member ON library_embedding_chunks FOR ALL USING(
 EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=library_embedding_chunks.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') AND w.deleted_at IS NULL)
) WITH CHECK(
 EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=library_embedding_chunks.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN('owner','editor') AND w.deleted_at IS NULL)
);
ALTER TABLE library_embedding_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_embedding_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY embedding_call_owner ON library_embedding_calls FOR SELECT USING(learner_id=app_current_learner_id());
CREATE TRIGGER embedding_write_fence BEFORE INSERT OR UPDATE ON library_embedding_chunks FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();

CREATE FUNCTION sync_library_embedding_block_v1(p_block uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b blocks%ROWTYPE;body text;
BEGIN
 SELECT * INTO b FROM blocks WHERE id=p_block;
 IF NOT FOUND THEN RETURN; END IF;
 IF b.deleted_at IS NOT NULL THEN DELETE FROM library_embedding_chunks WHERE block_id=b.id;RETURN;END IF;
 body:=sushua_source_representation(b.text,b.markdown,b.block_type::text,CASE WHEN b.block_type='table' AND nullif(b.markdown,'') IS NOT NULL THEN 'markdown' ELSE 'text' END);
 IF nullif(trim(body),'') IS NULL OR b.block_type='image' THEN DELETE FROM library_embedding_chunks WHERE block_id=b.id;RETURN; END IF;
 DELETE FROM library_embedding_chunks WHERE block_id=b.id AND (source_hash<>b.source_hash OR input_hash<>encode(sha256(convert_to(substring(body FROM start_character+1 FOR 1800),'UTF8')),'hex'));
 INSERT INTO library_embedding_chunks(workspace_id,document_version_id,block_id,start_character,text_content,source_hash,input_hash)
 SELECT b.workspace_id,b.document_version_id,b.id,pos-1,substring(body FROM pos FOR 1800),b.source_hash,
 encode(sha256(convert_to(substring(body FROM pos FOR 1800),'UTF8')),'hex')
 FROM generate_series(1,length(body),1600) pos
 WHERE length(trim(substring(body FROM pos FOR 1800)))>0 ON CONFLICT DO NOTHING;
END $$;
CREATE FUNCTION queue_library_embedding_block_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN PERFORM sync_library_embedding_block_v1(NEW.id);RETURN NEW;END $$;
CREATE TRIGGER library_embedding_block_changed AFTER INSERT OR UPDATE OF text,markdown,source_hash,deleted_at ON blocks
 FOR EACH ROW EXECUTE FUNCTION queue_library_embedding_block_v1();
-- Only current ready documents are backfilled; old published sources remain intact.
DO $$ DECLARE r record;BEGIN FOR r IN SELECT b.id FROM blocks b JOIN document_versions v ON v.id=b.document_version_id AND v.status='ready'
 JOIN documents d ON d.current_version_id=v.id AND d.deleted_at IS NULL JOIN workspaces w ON w.id=d.workspace_id AND w.deleted_at IS NULL
 WHERE b.deleted_at IS NULL LOOP PERFORM sync_library_embedding_block_v1(r.id); END LOOP;END $$;

-- Encoding belongs to an already funded import or chat, not a second charge.
CREATE FUNCTION library_embedding_energy_v1(p_workspace uuid,p_kind text,p_source text,p_resource uuid) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE rid uuid;actor uuid:=app_current_learner_id();created timestamptz;r energy_requests%ROWTYPE;
BEGIN
 IF p_kind='index' AND p_source='document' THEN
  SELECT v.created_at INTO created FROM document_versions v JOIN documents d ON d.current_version_id=v.id AND d.deleted_at IS NULL
  JOIN workspaces w ON w.id=v.workspace_id AND w.created_by_learner_id=actor AND w.deleted_at IS NULL
  WHERE v.id=p_resource AND v.workspace_id=p_workspace AND v.status='ready';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found';END IF;
  SELECT request_id INTO rid FROM energy_included_sources WHERE document_version_id=p_resource;
  IF rid IS NULL THEN SELECT l.request_id INTO rid FROM energy_work_links l JOIN jobs j ON l.source='job' AND l.resource_id=j.id WHERE j.resource_id=p_resource AND j.type='document.parse' AND l.learner_id=actor ORDER BY j.requested_at LIMIT 1;END IF;
  IF rid IS NULL THEN SELECT e.id INTO rid FROM course_note_sections n JOIN energy_requests e ON e.request_key='session:'||n.session_id::text JOIN energy_accounts a ON a.id=e.account_id WHERE n.document_version_id=p_resource AND n.learner_id=actor AND (a.learner_id=actor OR a.user_id=(SELECT user_id FROM learners WHERE id=actor)) LIMIT 1;END IF;
 ELSIF p_kind='query' AND p_source='chat' THEN
  SELECT e.id,e.created_at INTO rid,created FROM energy_requests e JOIN energy_chat_receipts c ON c.request_id=e.id
  JOIN energy_accounts a ON a.id=e.account_id WHERE e.id=p_resource AND NOT c.completed AND c.lease_until>now()
  AND (a.learner_id=actor OR a.user_id=(SELECT user_id FROM learners WHERE id=actor));
 ELSIF p_kind='query' AND p_source='course' THEN
  SELECT c.created_at INTO created FROM course_jobs c WHERE c.id=p_resource AND c.workspace_id=p_workspace AND c.learner_id=actor AND c.kind='chat' AND c.state='running';
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found';END IF;
  SELECT request_id INTO rid FROM energy_work_links WHERE source='course' AND resource_id=p_resource AND learner_id=actor;
 ELSE RAISE EXCEPTION 'invalid_embedding_energy';END IF;
 IF rid IS NULL THEN
  IF created<(SELECT activated_at FROM energy_policy WHERE id) THEN RETURN NULL;END IF;
  IF p_kind='index' AND (SELECT unlimited FROM energy_policy WHERE id) THEN RETURN NULL;END IF;
  RAISE EXCEPTION 'energy_insufficient';
 END IF;
 SELECT * INTO r FROM energy_requests WHERE id=rid;
 IF NOT EXISTS(SELECT 1 FROM energy_accounts a WHERE a.id=r.account_id AND (a.learner_id=actor OR a.user_id=(SELECT user_id FROM learners WHERE id=actor))) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 IF r.state='released' OR r.authorized_quantity<coalesce(r.required_quantity,r.authorized_quantity) OR (NOT r.unlimited AND r.authorized_quantity=0) THEN RAISE EXCEPTION 'energy_confirmation_required';END IF;
 RETURN rid;
END $$;
CREATE FUNCTION reserve_library_embedding_call_v1(p_id uuid,p_workspace uuid,p_kind text,p_hash text,p_characters integer,p_source text,p_resource uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=app_current_learner_id();energy_id uuid;
BEGIN
 IF actor IS NULL OR p_kind NOT IN('index','query') OR p_hash !~ '^[a-f0-9]{64}$' OR p_characters NOT BETWEEN 1 AND 64000 THEN RAISE EXCEPTION 'invalid_embedding_call';END IF;
 PERFORM assert_learner_access_v1(actor);
 IF NOT EXISTS(SELECT 1 FROM learner_feature_consents WHERE learner_id=actor AND feature='site_ai' AND revoked_at IS NULL) THEN RAISE EXCEPTION 'ai_consent_required';END IF;
 IF p_workspace IS NOT NULL AND NOT EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE w.id=p_workspace AND w.deleted_at IS NULL AND m.learner_id=actor AND m.role IN('owner','editor')) THEN RAISE EXCEPTION 'not_found';END IF;
 IF p_kind='index' AND p_workspace IS NULL THEN RAISE EXCEPTION 'invalid_embedding_call';END IF;
 energy_id:=library_embedding_energy_v1(p_workspace,p_kind,p_source,p_resource);
 INSERT INTO library_embedding_calls(id,workspace_id,learner_id,kind,profile,input_hash,input_characters,energy_request_id,resource_id)
 VALUES(p_id,p_workspace,actor,p_kind,'doubao-embedding-vision-251215:1024:v1',p_hash,p_characters,energy_id,p_resource);
 RETURN true;
END $$;
CREATE FUNCTION finish_library_embedding_call_v1(p_id uuid,p_state text,p_usage jsonb,p_error text) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_state NOT IN('succeeded','rejected','unknown') THEN RAISE EXCEPTION 'invalid_embedding_outcome';END IF;
 UPDATE library_embedding_calls SET state=p_state,usage=p_usage,error_code=p_error,finished_at=now()
 WHERE id=p_id AND learner_id=app_current_learner_id() AND state='reserved';
 IF NOT FOUND THEN RAISE EXCEPTION 'embedding_call_not_reserved';END IF;
END $$;

CREATE FUNCTION claim_library_embeddings_v1() RETURNS TABLE(id uuid,workspace_id uuid,document_version_id uuid,learner_id uuid,lease_token uuid,text_content text)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target uuid;target_version uuid;token uuid:=gen_random_uuid();
BEGIN
 -- A worker crash after sending may have consumed quota: do not replay it.
 UPDATE library_embedding_calls a SET state='unknown',error_code='embedding_worker_interrupted',finished_at=now() WHERE a.state='reserved' AND a.id IN(SELECT c.call_id FROM library_embedding_chunks c WHERE c.state='running' AND c.lease_until<now());
 UPDATE library_embedding_chunks c SET state='unknown',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE c.state='running' AND c.lease_until<now();
 SELECT c.workspace_id,c.document_version_id INTO target,target_version FROM library_embedding_chunks c JOIN blocks b ON b.id=c.block_id AND b.deleted_at IS NULL AND b.source_hash=c.source_hash
 JOIN documents d ON d.current_version_id=c.document_version_id AND d.deleted_at IS NULL
 JOIN document_versions v ON v.id=d.current_version_id AND v.status='ready'
 JOIN workspaces w ON w.id=c.workspace_id AND w.deleted_at IS NULL
 JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=w.created_by_learner_id AND m.role IN('owner','editor')
 JOIN learners l ON l.id=w.created_by_learner_id
 WHERE c.state='queued' AND c.run_after<=now() AND c.attempts<3
 AND NOT EXISTS(SELECT 1 FROM account_access a WHERE a.user_id=l.user_id AND a.banned)
 AND EXISTS(SELECT 1 FROM learner_feature_consents s WHERE s.learner_id=w.created_by_learner_id AND s.feature='site_ai' AND s.revoked_at IS NULL)
 ORDER BY c.run_after,c.created_at FOR UPDATE OF c SKIP LOCKED LIMIT 1;
 IF target IS NULL THEN RETURN;END IF;
 RETURN QUERY WITH picked AS(
  SELECT c.id FROM library_embedding_chunks c JOIN blocks b ON b.id=c.block_id AND b.deleted_at IS NULL AND b.source_hash=c.source_hash
  JOIN documents d ON d.current_version_id=c.document_version_id AND d.deleted_at IS NULL
  JOIN document_versions v ON v.id=d.current_version_id AND v.status='ready'
  WHERE c.workspace_id=target AND c.document_version_id=target_version AND c.state='queued' AND c.run_after<=now() AND c.attempts<3
  ORDER BY c.created_at,c.block_id,c.start_character FOR UPDATE OF c SKIP LOCKED LIMIT 16
 ),updated AS(
  UPDATE library_embedding_chunks c SET state='running',attempts=c.attempts+1,lease_token=token,lease_until=now()+interval '2 minutes',updated_at=now()
  WHERE c.id IN(SELECT p.id FROM picked p) RETURNING c.*
 ) SELECT u.id,u.workspace_id,u.document_version_id,w.created_by_learner_id,token,u.text_content FROM updated u JOIN workspaces w ON w.id=u.workspace_id ORDER BY u.block_id,u.start_character;
END $$;

REVOKE ALL ON FUNCTION sync_library_embedding_block_v1(uuid),queue_library_embedding_block_v1(),library_embedding_energy_v1(uuid,text,text,uuid),reserve_library_embedding_call_v1(uuid,uuid,text,text,integer,text,uuid),finish_library_embedding_call_v1(uuid,text,jsonb,text),claim_library_embeddings_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'blocks','SELECT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON library_embedding_chunks TO %I',r.rolname);
  EXECUTE format('GRANT SELECT ON library_embedding_calls TO %I',r.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION reserve_library_embedding_call_v1(uuid,uuid,text,text,integer,text,uuid),finish_library_embedding_call_v1(uuid,text,jsonb,text) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v3(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_library_embeddings_v1() TO %I',r.rolname);
 END LOOP;
END $$;
