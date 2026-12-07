-- Drafts never become editable notes until the owning generation publishes successfully.
CREATE TABLE course_note_drafts(
 workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 job_id uuid REFERENCES course_jobs(id) ON DELETE CASCADE,
 work_item_id uuid REFERENCES course_work_items(id) ON DELETE CASCADE,
 generation_kind text GENERATED ALWAYS AS (CASE WHEN job_id IS NOT NULL THEN 'job' ELSE 'section' END) STORED,
 generation_id uuid GENERATED ALWAYS AS (coalesce(job_id,work_item_id)) STORED,
 part integer NOT NULL CHECK(part>=0),attempt integer NOT NULL,revision bigint NOT NULL DEFAULT 1,
 state text NOT NULL CHECK(state IN ('prepared','sent','complete','rejected')),
 markdown text NOT NULL DEFAULT '',sources jsonb NOT NULL DEFAULT '[]',response jsonb,receipt jsonb,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((job_id IS NULL)<>(work_item_id IS NULL)),CHECK(octet_length(markdown)<=200000),
 PRIMARY KEY(generation_kind,generation_id,part)
);
CREATE TABLE course_note_visuals(
 id uuid PRIMARY KEY,note_id uuid NOT NULL REFERENCES course_artifacts(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 note_version integer NOT NULL,request jsonb NOT NULL,job_id uuid REFERENCES course_jobs(id) ON DELETE SET NULL,
 definition jsonb,static_svg text,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX course_note_visuals_note ON course_note_visuals(note_id);
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['course_note_drafts','course_note_visuals'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY note_private ON %I FOR ALL USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))',t);
  EXECUTE format('CREATE TRIGGER note_data_fence BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write()',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO %I',t,r.rolname);
  END LOOP;
 END LOOP;
END $$;
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_note_visuals_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE op learning_data_operations%ROWTYPE;t text;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 FOREACH t IN ARRAY ARRAY['course_note_visuals','course_note_drafts'] LOOP
  EXECUTE format('DELETE FROM %I WHERE learner_id=$1 AND ($2=''all'' OR workspace_id=ANY($3))',t) USING op.learner_id,op.scope,op.course_ids;
 END LOOP;
 PERFORM finish_learning_delete_before_note_visuals_v1(p_id);
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_note_visuals_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;cs jsonb='[]';records jsonb;t text;rows jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_note_visuals_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  records:=coalesce(c->'records','{}');
  FOREACH t IN ARRAY ARRAY['course_note_visuals','course_note_drafts'] LOOP
   EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)),''[]''::jsonb) FROM %I r WHERE workspace_id=$1 AND learner_id=$2',t) INTO rows USING (c->>'id')::uuid,op.learner_id;
   records:=records||jsonb_build_object(t,rows);
  END LOOP;
  cs:=cs||jsonb_build_array(c||jsonb_build_object('records',records));
 END LOOP;
 RETURN result||jsonb_build_object('courses',cs);
END $$;
DO $$ DECLARE name text;r record;BEGIN
 FOREACH name IN ARRAY ARRAY['finish_learning_delete','snapshot_learning_data'] LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %I(uuid) FROM PUBLIC',name||'_v1');
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,name||'_before_note_visuals_v1(uuid)','EXECUTE') LOOP
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I(uuid) TO %I',name||'_v1',r.rolname);
  END LOOP;
 END LOOP;
END $$;
