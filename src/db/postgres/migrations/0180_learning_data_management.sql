-- Durable user data operations. No credentials or export contents in the public task projection.
CREATE TABLE learning_data_operations (
 id uuid PRIMARY KEY, learner_id uuid NOT NULL REFERENCES learners(id),
 kind text NOT NULL CHECK(kind IN ('notes','records','delete')),
 storage_settle_at timestamptz,
 scope text NOT NULL CHECK(scope IN ('all','selected')), input jsonb NOT NULL,
 course_ids uuid[] NOT NULL, purge_ids uuid[] NOT NULL DEFAULT '{}', cleanup_prefixes text[] NOT NULL DEFAULT '{}',
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','complete','failed','expired')),
 lease_token uuid, lease_until timestamptz, attempts integer NOT NULL DEFAULT 0,
 object_key text, error text, created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz, finished_at timestamptz, run_after timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_data_operation_queue ON learning_data_operations(state,run_after);
CREATE INDEX learning_data_operation_owner ON learning_data_operations(learner_id,created_at DESC);
ALTER TABLE learning_data_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_data_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY data_operation_owner ON learning_data_operations FOR SELECT USING(learner_id=app_current_learner_id());
CREATE TABLE learning_data_erased_courses (
 learner_id uuid NOT NULL REFERENCES learners(id), workspace_id uuid NOT NULL,
 operation_id uuid NOT NULL REFERENCES learning_data_operations(id),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,workspace_id)
);
ALTER TABLE learning_data_erased_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_data_erased_courses FORCE ROW LEVEL SECURITY;
CREATE POLICY data_erasure_owner ON learning_data_erased_courses FOR SELECT USING(learner_id=app_current_learner_id());

CREATE FUNCTION learning_data_workspace_available(p_workspace uuid,p_learner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=p_workspace AND deleted_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM learning_data_erased_courses WHERE workspace_id=p_workspace AND learner_id=p_learner)
$$;
-- Fence late writers, including SECURITY DEFINER worker publication functions.
CREATE FUNCTION guard_learning_data_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE wid uuid; actor uuid;
BEGIN
 wid:=(to_jsonb(NEW)->>'workspace_id')::uuid;
 IF wid IS NULL THEN RETURN NEW; END IF;
 PERFORM 1 FROM workspaces WHERE id=wid AND deleted_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'workspace_deleted'; END IF;
 actor:=coalesce((to_jsonb(NEW)->>'learner_id')::uuid,app_current_learner_id());
 IF EXISTS(SELECT 1 FROM learning_data_erased_courses WHERE workspace_id=wid AND learner_id=actor) THEN RAISE EXCEPTION 'workspace_deleted'; END IF;
 RETURN NEW;
END $$;
DO $$ DECLARE t record; BEGIN
 FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN pg_class p ON p.relname=c.table_name AND p.relnamespace='public'::regnamespace
 WHERE c.table_schema='public' AND c.column_name='workspace_id' AND p.relkind='r'
 AND c.table_name NOT IN ('learning_data_erased_courses','legacy_bank_mappings') LOOP
  EXECUTE format('CREATE TRIGGER data_write_fence BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write()',t.table_name);
  IF (SELECT relrowsecurity FROM pg_class WHERE oid=format('public.%I',t.table_name)::regclass) THEN
   EXECUTE format('CREATE POLICY data_read_fence ON %I AS RESTRICTIVE FOR SELECT USING (learning_data_workspace_available(workspace_id,app_current_learner_id()))',t.table_name);
  END IF;
 END LOOP;
END $$;
CREATE POLICY data_workspace_read_fence ON workspaces AS RESTRICTIVE FOR SELECT USING (NOT EXISTS(SELECT 1 FROM learning_data_erased_courses e WHERE e.workspace_id=id AND e.learner_id=app_current_learner_id()));

CREATE FUNCTION request_learning_data_v1(p_id uuid,p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE who uuid:=app_current_learner_id(); old learning_data_operations%ROWTYPE; ids uuid[]; purges uuid[]:='{}'; w record; successor uuid; k text:=p_input->>'kind'; s text:=p_input->>'scope';
BEGIN
 IF who IS NULL OR p_id IS NULL OR k IS NULL OR k NOT IN ('notes','records','delete') OR s IS NULL OR s NOT IN ('all','selected') THEN RAISE EXCEPTION 'invalid_request'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('learning-data:'||who::text,0));
 SELECT * INTO old FROM learning_data_operations WHERE id=p_id;
 IF FOUND THEN
  IF old.learner_id<>who OR old.input<>p_input THEN RAISE EXCEPTION 'idempotency_conflict'; END IF;
  RETURN jsonb_build_object('id',old.id);
 END IF;
 IF EXISTS(SELECT 1 FROM learning_data_operations WHERE learner_id=who AND kind='delete' AND state IN ('queued','running','failed')) THEN RAISE EXCEPTION 'deletion_pending'; END IF;
 IF (SELECT count(*) FROM learning_data_operations WHERE learner_id=who AND created_at>now()-interval '1 hour')>=20 THEN RAISE EXCEPTION 'rate_limited'; END IF;
 IF s='all' THEN SELECT coalesce(array_agg(id ORDER BY id),'{}') INTO ids FROM workspaces WHERE created_by_learner_id=who AND deleted_at IS NULL;
 ELSE
  SELECT array_agg(DISTINCT v::uuid ORDER BY v::uuid) INTO ids FROM jsonb_array_elements_text(p_input->'courseIds') v;
  IF coalesce(cardinality(ids),0)=0 OR cardinality(ids)>1000 THEN RAISE EXCEPTION 'invalid_request'; END IF;
 END IF;
 PERFORM 1 FROM workspaces WHERE id=ANY(ids) ORDER BY id FOR UPDATE;
 IF (SELECT count(*) FROM workspaces WHERE id=ANY(ids) AND created_by_learner_id=who AND deleted_at IS NULL)<>cardinality(ids) THEN RAISE EXCEPTION 'not_found'; END IF;
 IF k='delete' AND (CASE WHEN s='all' THEN p_input->>'confirmation' IS DISTINCT FROM '清空学习数据' ELSE cardinality(ids)<>1 OR p_input->>'confirmation' IS DISTINCT FROM (SELECT title FROM workspaces WHERE id=ids[1]) END) THEN RAISE EXCEPTION 'confirmation_required'; END IF;
 INSERT INTO learning_data_operations(id,learner_id,kind,scope,input,course_ids) VALUES(p_id,who,k,s,p_input,ids);
 IF k='delete' THEN
  -- Stop queue publication before making the workspace inaccessible.
  UPDATE course_jobs SET state='cancelled',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=ANY(ids) AND state IN ('queued','running');
  UPDATE jobs SET state='cancelled',cancel_reason='user_data_delete',finished_at=now(),updated_at=now() WHERE workspace_id=ANY(ids) AND state IN ('queued','running','cancel_requested');
  FOR w IN SELECT * FROM workspaces WHERE id=ANY(ids) ORDER BY id LOOP
   SELECT learner_id INTO successor FROM workspace_members WHERE workspace_id=w.id AND learner_id<>who ORDER BY (role='owner') DESC,learner_id LIMIT 1;
   IF successor IS NULL THEN
    purges:=array_append(purges,w.id);
    UPDATE workspaces SET deleted_at=now(),updated_at=now() WHERE id=w.id;
   ELSE
    -- Shared content remains usable by remaining members; the deleting learner loses access.
    UPDATE workspace_members SET role='viewer' WHERE workspace_id=w.id AND learner_id=who;
    UPDATE workspace_members SET role='owner' WHERE workspace_id=w.id AND learner_id=successor;
    UPDATE workspaces SET created_by_learner_id=successor,updated_at=now() WHERE id=w.id;
   END IF;
   INSERT INTO learning_data_erased_courses(learner_id,workspace_id,operation_id) VALUES(who,w.id,p_id) ON CONFLICT DO NOTHING;
  END LOOP;
  IF s='all' THEN
   INSERT INTO learning_data_erased_courses(learner_id,workspace_id,operation_id) SELECT who,workspace_id,p_id FROM workspace_members WHERE learner_id=who ON CONFLICT DO NOTHING;
  END IF;
  UPDATE learning_data_operations SET cleanup_prefixes=ARRAY(
   SELECT DISTINCT prefix FROM (
    SELECT 'course-recordings/'||workspace_id::text||'/'||who::text||'/' AS prefix FROM course_recording_chunks WHERE learner_id=who AND (s='all' OR workspace_id=ANY(ids)) AND NOT(workspace_id=ANY(purges))
    UNION SELECT 'course-media/'||workspace_id::text||'/'||id::text||'/' FROM course_artifacts WHERE learner_id=who AND (s='all' OR workspace_id=ANY(ids)) AND NOT(workspace_id=ANY(purges))
    UNION SELECT 'course-media/'||workspace_id::text||'/'||id::text||'/' FROM course_jobs WHERE learner_id=who AND (s='all' OR workspace_id=ANY(ids)) AND NOT(workspace_id=ANY(purges))
   ) prefixes) WHERE id=p_id;
  UPDATE learning_data_operations SET purge_ids=purges,storage_settle_at=CASE WHEN EXISTS(SELECT 1 FROM source_assets WHERE workspace_id=ANY(purges)) THEN now()+interval '6 minutes' END WHERE id=p_id;
  -- Invalidate earlier downloadable copies immediately.
  UPDATE learning_data_operations SET expires_at=now() WHERE learner_id=who AND kind<>'delete' AND (s='all' OR course_ids&&ids);
 END IF;
 RETURN jsonb_build_object('id',p_id);
END $$;

CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE; w record; t text; rows jsonb; records jsonb; courses jsonb:='[]'; personal jsonb:='{}';
BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind IN ('notes','records');
 IF EXISTS(SELECT 1 FROM workspaces WHERE id=ANY(op.course_ids) AND (deleted_at IS NOT NULL OR created_by_learner_id<>op.learner_id)) OR (SELECT count(*) FROM workspaces WHERE id=ANY(op.course_ids))<>cardinality(op.course_ids) THEN RAISE EXCEPTION 'workspace_deleted'; END IF;
 FOR w IN SELECT id,title FROM workspaces WHERE id=ANY(op.course_ids) ORDER BY id LOOP
  records:='{}';
  FOREACH t IN ARRAY ARRAY['documents','document_versions','questions','question_versions','question_sources','question_explanations','flashcard_decks','flashcards','flashcard_versions','flashcard_sources','concepts','concept_sources'] LOOP
   EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]'') FROM %I x WHERE workspace_id=$1',t) INTO rows USING w.id;
   records:=records||jsonb_build_object(t,rows);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['course_artifacts','course_artifact_versions','attempts','response_assessments','review_states','review_logs','mastery_states','mastery_events','learning_assists','annotation_documents'] LOOP
   EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]'') FROM %I x WHERE workspace_id=$1 AND learner_id=$2',t) INTO rows USING w.id,op.learner_id;
   records:=records||jsonb_build_object(t,rows);
  END LOOP;
  SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') INTO rows FROM responses r JOIN attempts a ON a.id=r.attempt_id WHERE r.workspace_id=w.id AND a.learner_id=op.learner_id;
  records:=records||jsonb_build_object('responses',rows);
  courses:=courses||jsonb_build_array(jsonb_build_object('id',w.id,'title',w.title,'notes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title,'body',body)),'[]') FROM course_artifacts WHERE workspace_id=w.id AND learner_id=op.learner_id AND kind='note'),'records',records));
 END LOOP;
 IF op.scope='all' THEN
  FOREACH t IN ARRAY ARRAY['course_artifacts','course_artifact_versions','attempts','response_assessments','review_states','review_logs','mastery_states','mastery_events','learning_assists','annotation_documents'] LOOP
   EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)),''[]'') FROM %I x WHERE learner_id=$1 AND (workspace_id IS NULL OR NOT(workspace_id=ANY($2)))',t) INTO rows USING op.learner_id,op.course_ids;
   personal:=personal||jsonb_build_object(t,rows);
  END LOOP;
  SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') INTO rows FROM responses r JOIN attempts a ON a.id=r.attempt_id WHERE a.learner_id=op.learner_id AND NOT(r.workspace_id=ANY(op.course_ids));
  personal:=personal||jsonb_build_object('responses',rows);
 END IF;
 RETURN jsonb_build_object('courses',courses,'personal',personal);
END $$;

CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;t text;pending text[];remaining text[];progress boolean; ids uuid[];
BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 ids:=op.purge_ids;
 -- One statement makes all related rows disappear together, including version/parent cycles.
 -- PostgreSQL still checks every FK: a new unhandled dependency rolls the whole deletion back.
 SELECT string_agg(format('d_%s AS (DELETE FROM %I WHERE workspace_id=ANY($1))',row_number,table_name),',') INTO t
 FROM (SELECT c.table_name,row_number() OVER(ORDER BY c.table_name) FROM information_schema.columns c
 JOIN information_schema.tables it ON it.table_schema=c.table_schema AND it.table_name=c.table_name
 WHERE c.table_schema='public' AND c.column_name='workspace_id' AND it.table_type='BASE TABLE'
 AND c.table_name NOT IN ('learning_data_erased_courses')) q;
 EXECUTE 'WITH '||t||', console_cleanup AS (DELETE FROM console_retries WHERE original_job_id IN (SELECT id FROM jobs WHERE workspace_id=ANY($1))) DELETE FROM workspaces WHERE id=ANY($1) AND deleted_at IS NOT NULL' USING ids;
 -- Personal progress in shared courses is erased without deleting their content.
 DELETE FROM course_jobs WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_artifact_versions WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_artifacts WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM course_recording_chunks WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM response_assessments WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM learning_assists WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 DELETE FROM attempts WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids));
 FOREACH t IN ARRAY ARRAY['review_logs','review_states','mastery_events','mastery_states','annotation_documents'] LOOP
  EXECUTE format('DELETE FROM %I WHERE learner_id=$1 AND ($2=''all'' OR workspace_id=ANY($3))',t) USING op.learner_id,op.scope,op.course_ids;
 END LOOP;
 IF op.scope='all' THEN DELETE FROM annotation_bank_access WHERE learner_id=op.learner_id; END IF;
END $$;

CREATE FUNCTION claim_learning_data_v1(p_token uuid) RETURNS SETOF learning_data_operations LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target uuid;
BEGIN
 SELECT id INTO target FROM learning_data_operations WHERE (state='queued' OR state='running' AND lease_until<now()) AND run_after<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1;
 RETURN QUERY UPDATE learning_data_operations SET state='running',lease_token=p_token,lease_until=now()+interval '10 minutes',attempts=attempts+1 WHERE id=target RETURNING *;
END $$;
CREATE FUNCTION retry_learning_data_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 UPDATE learning_data_operations SET state='queued',error=NULL,run_after=now() WHERE id=p_id AND learner_id=app_current_learner_id() AND state='failed';
 IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
END $$;
REVOKE ALL ON FUNCTION request_learning_data_v1(uuid,jsonb),snapshot_learning_data_v1(uuid),finish_learning_delete_v1(uuid),claim_learning_data_v1(uuid),retry_learning_data_v1(uuid),guard_learning_data_write() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'workspaces','SELECT') LOOP
  EXECUTE format('GRANT SELECT ON learning_data_operations,learning_data_erased_courses TO %I',r.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION request_learning_data_v1(uuid,jsonb),retry_learning_data_v1(uuid) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_v1()','EXECUTE') LOOP
  EXECUTE format('GRANT SELECT,UPDATE ON learning_data_operations TO %I',r.rolname);
  EXECUTE format('CREATE POLICY %I ON learning_data_operations TO %I USING(true) WITH CHECK(true)','data_worker_'||r.rolname,r.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION snapshot_learning_data_v1(uuid),finish_learning_delete_v1(uuid),claim_learning_data_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;

CREATE FUNCTION lock_learning_data_media_v1(p_workspace uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM 1 FROM workspaces WHERE id=p_workspace AND deleted_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'workspace_deleted'; END IF;
END $$;
