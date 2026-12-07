-- V2: append-only task publication and immutable plans. Historical questions are untouched.
ALTER TABLE learning_preparations DROP CONSTRAINT learning_preparations_requested_count_check;
ALTER TABLE learning_preparations ADD CONSTRAINT learning_preparations_requested_count_check CHECK ((generation_intent='count' AND requested_count BETWEEN 1 AND 100) OR (generation_intent<>'count' AND requested_count IS NULL));
ALTER TABLE learning_preparations ADD COLUMN plan_snapshot jsonb;
ALTER TABLE learning_batches ADD COLUMN generated_result jsonb;
ALTER TABLE learning_batches ADD COLUMN generation_id uuid;
ALTER TABLE question_versions ADD COLUMN source_chunk_id text;
ALTER TABLE question_versions ADD COLUMN generation_item_id text;
CREATE UNIQUE INDEX question_versions_generation_item_v2 ON question_versions(workspace_id,generation_item_id) WHERE generation_item_id IS NOT NULL;
CREATE TABLE learning_generation_items (
 workspace_id uuid NOT NULL, preparation_id uuid NOT NULL, item_id text NOT NULL CHECK(item_id ~ '^[a-f0-9]{64}$'),
 chunk_id text NOT NULL CHECK(chunk_id ~ '^[a-f0-9]{64}$'), angle text NOT NULL CHECK(angle IN ('understand','compare','apply')),
 ordinal integer NOT NULL, batch_ordinal integer NOT NULL,
 question_version_id uuid, PRIMARY KEY(workspace_id,item_id), UNIQUE(preparation_id,ordinal),
 FOREIGN KEY(workspace_id,preparation_id) REFERENCES learning_preparations(workspace_id,id),
 FOREIGN KEY(workspace_id,question_version_id) REFERENCES question_versions(workspace_id,id)
);
ALTER TABLE learning_generation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_generation_items FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_item_member_read ON learning_generation_items FOR SELECT USING(EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=learning_generation_items.workspace_id AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
CREATE POLICY learning_item_editor_write ON learning_generation_items FOR ALL USING(EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=learning_generation_items.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL));
CREATE FUNCTION protect_learning_plan_v2() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.plan_snapshot IS NOT NULL AND NEW.plan_snapshot IS DISTINCT FROM OLD.plan_snapshot THEN RAISE EXCEPTION 'learning_plan_immutable'; END IF;
 RETURN NEW; END $$;
CREATE TRIGGER learning_plan_immutable BEFORE UPDATE ON learning_preparations FOR EACH ROW EXECUTE FUNCTION protect_learning_plan_v2();

-- Enforce identity, replay and final target even if multiple callbacks race.
ALTER FUNCTION publish_worker_ai_question_v2(uuid,integer,uuid,uuid,uuid,text,jsonb) RENAME TO publish_worker_ai_question_before_tasks_v2;
CREATE FUNCTION publish_worker_ai_question_v2(p_job uuid,p_attempt integer,p_generation uuid,p_question uuid,p_version uuid,p_hash text,p_draft jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; p learning_preparations%ROWTYPE; item learning_generation_items%ROWTYPE; result jsonb; ready integer;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'worker_ai_question_job_mismatch'; END IF;
 SELECT lp.* INTO p FROM learning_batches b JOIN learning_preparations lp ON lp.id=b.preparation_id WHERE b.job_id=p_job FOR UPDATE OF lp;
 IF p.plan_snapshot IS NOT NULL THEN
  SELECT i.* INTO item FROM learning_generation_items i JOIN learning_batches b ON b.preparation_id=i.preparation_id AND b.ordinal=i.batch_ordinal
  WHERE i.preparation_id=p.id AND b.job_id=p_job AND i.item_id=p_draft->'rubric'->>'generation_item_id' AND i.chunk_id=p_draft->'rubric'->>'source_chunk_id' FOR UPDATE OF i;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation_item_invalid'; END IF;
  IF item.question_version_id IS NOT NULL THEN
   RETURN (SELECT jsonb_build_object('questionId',question_id,'questionVersionId',id,'origin','ai','version',version) FROM question_versions WHERE id=item.question_version_id);
  END IF;
  SELECT count(*) INTO ready FROM learning_generation_items WHERE preparation_id=p.id AND question_version_id IS NOT NULL;
  IF ready>=p.target_questions THEN RETURN jsonb_build_object('skipped',true); END IF;
 END IF;
 result:=publish_worker_ai_question_before_tasks_v2(p_job,p_attempt,p_generation,p_question,p_version,p_hash,p_draft);
 IF p.plan_snapshot IS NOT NULL THEN
  UPDATE question_versions SET source_chunk_id=item.chunk_id,generation_item_id=item.item_id WHERE id=(result->>'questionVersionId')::uuid;
  UPDATE learning_generation_items SET question_version_id=(result->>'questionVersionId')::uuid WHERE workspace_id=j.workspace_id AND item_id=item.item_id;
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION publish_worker_ai_question_v2(uuid,integer,uuid,uuid,uuid,text,jsonb) FROM PUBLIC;

CREATE FUNCTION stage_learning_batch_v2(p_job uuid,p_attempt integer,p_generation uuid,p_result jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE saved jsonb;
BEGIN
 PERFORM 1 FROM jobs WHERE id=p_job AND state='running' AND attempt=p_attempt AND timeout_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'learning_batch_job_mismatch'; END IF;
 IF p_result IS NOT NULL THEN
  UPDATE learning_batches SET generated_result=coalesce(generated_result,p_result),generation_id=coalesce(generation_id,p_generation) WHERE job_id=p_job;
 END IF;
 SELECT jsonb_build_object('result',generated_result,'generationId',generation_id,'auditStatus',(SELECT status FROM ai_generations WHERE id=generation_id)) INTO saved FROM learning_batches WHERE job_id=p_job;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION stage_learning_batch_v2(uuid,integer,uuid,jsonb) FROM PUBLIC;

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'publish_worker_ai_question_before_tasks_v2(uuid,integer,uuid,uuid,uuid,text,jsonb)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION publish_worker_ai_question_v2(uuid,integer,uuid,uuid,uuid,text,jsonb),stage_learning_batch_v2(uuid,integer,uuid,jsonb) TO %I',r.rolname);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION publish_worker_ai_question_before_tasks_v2(uuid,integer,uuid,uuid,uuid,text,jsonb) FROM %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'learning_batches','SELECT') LOOP
  EXECUTE format('GRANT SELECT ON learning_generation_items TO %I',r.rolname);
  IF has_table_privilege(r.rolname,'learning_batches','INSERT') THEN EXECUTE format('GRANT INSERT,UPDATE ON learning_generation_items TO %I',r.rolname); END IF;
 END LOOP;
END $$;
