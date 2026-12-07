CREATE TABLE learning_preparations (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id),
 document_version_id uuid NOT NULL, learner_id uuid NOT NULL REFERENCES learners(id),
 difficulty smallint NOT NULL DEFAULT 3 CHECK(difficulty IN (1,3,5)),
 state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','running','complete','partial','failed','paused')),
 target_count integer NOT NULL DEFAULT 0, effective_characters integer NOT NULL DEFAULT 0,
 error_code text, lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,document_version_id), UNIQUE(workspace_id,id),
 FOREIGN KEY(workspace_id,document_version_id) REFERENCES document_versions(workspace_id,id)
);
CREATE TABLE learning_batches (
 preparation_id uuid NOT NULL REFERENCES learning_preparations(id), workspace_id uuid NOT NULL,
 ordinal integer NOT NULL, title text NOT NULL, requested_count integer NOT NULL CHECK(requested_count BETWEEN 1 AND 10),
 sources jsonb NOT NULL, state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','running','complete','partial','failed','paused')),
 job_id uuid REFERENCES jobs(id), retry integer NOT NULL DEFAULT 0, error_code text,
 PRIMARY KEY(preparation_id,ordinal), FOREIGN KEY(workspace_id,preparation_id) REFERENCES learning_preparations(workspace_id,id)
);
CREATE TABLE question_auto_publications (
 workspace_id uuid NOT NULL, question_version_id uuid NOT NULL, published_at timestamptz NOT NULL DEFAULT now(),
 reason text NOT NULL CHECK(reason IN ('validated_generation','source_import')),
 PRIMARY KEY(workspace_id,question_version_id), FOREIGN KEY(workspace_id,question_version_id) REFERENCES question_versions(workspace_id,id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['learning_preparations','learning_batches','question_auto_publications'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY learning_member_read ON %I FOR SELECT USING (EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=%I.workspace_id AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL))',t,t);
  IF t<>'question_auto_publications' THEN
   EXECUTE format('CREATE POLICY learning_editor_write ON %I FOR ALL USING (EXISTS (SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=%I.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN (''owner'',''editor'') AND w.deleted_at IS NULL))',t,t);
  END IF;
 END LOOP;
END $$;
CREATE FUNCTION claim_learning_preparations_v1(p_limit integer) RETURNS SETOF learning_preparations
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 RETURN QUERY UPDATE learning_preparations p SET lease_until=now()+interval '45 seconds'
 WHERE p.id IN (SELECT q.id FROM learning_preparations q
 JOIN workspaces w ON w.id=q.workspace_id AND w.deleted_at IS NULL
 JOIN workspace_members m ON m.workspace_id=q.workspace_id AND m.learner_id=q.learner_id AND m.role IN ('owner','editor')
 WHERE q.state IN ('waiting','running') AND (q.lease_until IS NULL OR q.lease_until<now())
 ORDER BY q.updated_at LIMIT LEAST(GREATEST(p_limit,1),10) FOR UPDATE OF q SKIP LOCKED) RETURNING p.*;
END $$;
REVOKE ALL ON FUNCTION claim_learning_preparations_v1(integer) FROM PUBLIC;

ALTER TABLE question_generation_requests ADD COLUMN source_selection jsonb;
CREATE FUNCTION set_generation_sources_v1(p_job uuid,p_sources jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; s jsonb;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR j.workspace_id IS DISTINCT FROM app_current_workspace_id() OR j.learner_id IS DISTINCT FROM app_current_learner_id()
 OR j.state<>'queued' OR j.attempt<>0 THEN RAISE EXCEPTION 'generation_sources_unavailable'; END IF;
 IF jsonb_typeof(p_sources)<>'array' OR jsonb_array_length(p_sources)<1
 OR (SELECT sum(length(v->>'sourceQuote')) FROM jsonb_array_elements(p_sources) v)>20000 THEN RAISE EXCEPTION 'invalid_generation_sources'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p_sources) LOOP
  PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id
  JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
  WHERE b.workspace_id=j.workspace_id AND b.document_version_id=j.resource_id AND b.id=(s->>'blockId')::uuid
  AND b.page_id=(s->>'pageId')::uuid AND b.document_version_id=(s->>'documentVersionId')::uuid
  AND b.source_hash=s->>'sourceHash' AND b.bbox=s->'bbox' AND b.deleted_at IS NULL AND dv.status='ready'
  AND length(btrim(s->>'sourceQuote'))>0 AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s->>'sourceQuote')>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation_source_invalid'; END IF;
 END LOOP;
 UPDATE question_generation_requests SET source_selection=p_sources WHERE job_id=p_job AND (source_selection IS NULL OR source_selection=p_sources);
 IF NOT FOUND THEN RAISE EXCEPTION 'generation_sources_conflict'; END IF;
END $$;
REVOKE ALL ON FUNCTION set_generation_sources_v1(uuid,jsonb) FROM PUBLIC;
ALTER FUNCTION load_question_generation_input_v1(uuid) RENAME TO load_question_generation_input_before_learning_v1;
CREATE FUNCTION load_question_generation_input_v1(p_job_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; selection jsonb; s jsonb;
BEGIN
 result:=load_question_generation_input_before_learning_v1(p_job_id);
 SELECT source_selection INTO selection FROM question_generation_requests WHERE job_id=p_job_id;
 IF selection IS NOT NULL THEN
  FOR s IN SELECT value FROM jsonb_array_elements(selection) LOOP
   PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id
   JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
   WHERE b.workspace_id=(result->>'workspaceId')::uuid AND b.document_version_id=(result->>'documentVersionId')::uuid
   AND b.id=(s->>'blockId')::uuid AND b.page_id=(s->>'pageId')::uuid AND b.source_hash=s->>'sourceHash'
   AND b.deleted_at IS NULL AND dv.status='ready' AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s->>'sourceQuote')>0;
   IF NOT FOUND THEN RAISE EXCEPTION 'generation_source_invalid'; END IF;
  END LOOP;
  result:=jsonb_set(result,'{sources}',selection);
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION load_question_generation_input_v1(uuid) FROM PUBLIC;

-- This function never inserts a human confirmation. The caller also runs the draft validator.
CREATE FUNCTION publish_learning_question_v1(p_version uuid,p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE q questions%ROWTYPE; v question_versions%ROWTYPE; s question_sources%ROWTYPE;
BEGIN
 SELECT * INTO v FROM question_versions WHERE id=p_version AND workspace_id=app_current_workspace_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
 PERFORM 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=v.workspace_id
 AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL FOR SHARE OF m,w;
 IF NOT FOUND THEN RAISE EXCEPTION 'question_not_found'; END IF;
 SELECT * INTO q FROM questions WHERE id=v.question_id AND workspace_id=v.workspace_id FOR UPDATE;
 IF q.current_version_id IS DISTINCT FROM p_version OR q.status='archived' THEN RAISE EXCEPTION 'question_version_conflict'; END IF;
 IF p_reason NOT IN ('validated_generation','source_import') OR jsonb_array_length(v.answer)=0 THEN RETURN false; END IF;
 IF p_reason='validated_generation' AND NOT EXISTS(SELECT 1 FROM ai_question_publications a WHERE a.workspace_id=v.workspace_id AND a.question_version_id=p_version) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM question_sources WHERE question_version_id=p_version AND relation='supports_stem')
 OR NOT EXISTS(SELECT 1 FROM question_sources WHERE question_version_id=p_version AND relation='supports_answer') THEN RETURN false; END IF;
 FOR s IN SELECT * FROM question_sources WHERE question_version_id=p_version AND workspace_id=v.workspace_id LOOP
  PERFORM 1 FROM blocks b JOIN document_versions dv ON dv.id=b.document_version_id AND dv.workspace_id=b.workspace_id
  JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL
  WHERE b.id=s.block_id AND b.workspace_id=s.workspace_id AND b.document_version_id=s.document_version_id AND b.page_id=s.page_id
  AND b.deleted_at IS NULL AND dv.status='ready' AND b.source_hash=s.source_hash
  AND strpos(coalesce(nullif(b.text,''),b.markdown,''),s.source_quote)>0
  AND (s.bbox->>0)::numeric >= (b.bbox->>0)::numeric AND (s.bbox->>1)::numeric >= (b.bbox->>1)::numeric
  AND (s.bbox->>0)::numeric+(s.bbox->>2)::numeric <= (b.bbox->>0)::numeric+(b.bbox->>2)::numeric
  AND (s.bbox->>1)::numeric+(s.bbox->>3)::numeric <= (b.bbox->>1)::numeric+(b.bbox->>3)::numeric FOR SHARE OF b,dv,d;
  IF NOT FOUND THEN RETURN false; END IF;
 END LOOP;
 INSERT INTO question_auto_publications(workspace_id,question_version_id,reason) VALUES(v.workspace_id,p_version,p_reason) ON CONFLICT DO NOTHING;
 UPDATE questions SET status='ready' WHERE id=q.id AND workspace_id=q.workspace_id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION publish_learning_question_v1(uuid,text) FROM PUBLIC;
DO $$ DECLARE r record; api boolean; worker boolean; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper LOOP
  api:=EXISTS(SELECT 1 FROM pg_proc p WHERE proname='schedule_question_generation_v2' AND has_function_privilege(r.rolname,p.oid,'EXECUTE'));
  worker:=has_function_privilege(r.rolname,'load_question_generation_input_before_learning_v1(uuid)','EXECUTE');
  IF api OR worker THEN
   EXECUTE format('GRANT SELECT,INSERT,UPDATE ON learning_preparations,learning_batches TO %I',r.rolname);
   EXECUTE format('GRANT SELECT ON question_auto_publications TO %I',r.rolname);
   EXECUTE format('GRANT EXECUTE ON FUNCTION set_generation_sources_v1(uuid,jsonb) TO %I',r.rolname);
  END IF;
  IF worker THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION claim_learning_preparations_v1(integer),load_question_generation_input_v1(uuid),publish_learning_question_v1(uuid,text) TO %I',r.rolname);
  END IF;
 END LOOP;
END $$;
