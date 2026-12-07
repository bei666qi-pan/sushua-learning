CREATE TABLE learning_continuity (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 key text NOT NULL CHECK(length(key)<300),target jsonb NOT NULL,cursor jsonb NOT NULL DEFAULT '{}',
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','complete')),
 deferred_until timestamptz,revision integer NOT NULL DEFAULT 1,mutation_id uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(learner_id,key)
);
CREATE INDEX learning_continuity_recent ON learning_continuity(learner_id,updated_at DESC);
CREATE TABLE learning_preferences (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 value jsonb NOT NULL DEFAULT '{}',revision integer NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE learning_continuity ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_continuity FORCE ROW LEVEL SECURITY;
ALTER TABLE learning_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY continuity_owner ON learning_continuity USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
CREATE POLICY preferences_owner ON learning_preferences USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
CREATE TRIGGER continuity_data_fence BEFORE INSERT OR UPDATE ON learning_continuity FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();
REVOKE ALL ON learning_continuity,learning_preferences FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON learning_continuity,learning_preferences TO %I',r.rolname);
 END LOOP;
END $$;
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_continuity_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id AND kind='delete' FOR UPDATE;
 DELETE FROM learning_continuity WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.purge_ids));
 IF op.scope='all' THEN DELETE FROM learning_preferences WHERE learner_id=op.learner_id;END IF;
 PERFORM finish_learning_delete_before_continuity_v1(p_id);
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_continuity_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ DECLARE op learning_data_operations%ROWTYPE;result jsonb;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_continuity_v1(p_id);
 RETURN result||jsonb_build_object('personal',coalesce(result->'personal','{}')||jsonb_build_object(
  'learning_continuity',(SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]') FROM learning_continuity c WHERE c.learner_id=op.learner_id AND (op.scope='all' OR c.workspace_id=ANY(op.purge_ids))),
  'learning_preferences',(SELECT coalesce(jsonb_agg(to_jsonb(p)),'[]') FROM learning_preferences p WHERE p.learner_id=op.learner_id AND op.scope='all')));
END $$;
DO $$ DECLARE f text;r record;BEGIN
 FOREACH f IN ARRAY ARRAY['finish_learning_delete','snapshot_learning_data'] LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %I(uuid) FROM PUBLIC',f||'_v1');
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,f||'_before_continuity_v1(uuid)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %I(uuid) TO %I',f||'_v1',r.rolname);END LOOP;
 END LOOP;
END $$;
