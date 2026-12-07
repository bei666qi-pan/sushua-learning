CREATE TABLE annotation_documents (
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 scope_key text NOT NULL,
 scope jsonb NOT NULL,
 workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
 question_version_id uuid REFERENCES question_versions(id) ON DELETE CASCADE,
 document jsonb NOT NULL,
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(learner_id,scope_key)
);
CREATE TABLE annotation_operations (
 learner_id uuid NOT NULL,
 scope_key text NOT NULL,
 operation_id uuid NOT NULL,
 revision integer NOT NULL,
 operation jsonb NOT NULL,
 PRIMARY KEY(learner_id,scope_key,operation_id),
 UNIQUE(learner_id,scope_key,revision),
 FOREIGN KEY(learner_id,scope_key) REFERENCES annotation_documents(learner_id,scope_key) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX annotation_workspace ON annotation_documents(workspace_id);
ALTER TABLE annotation_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE annotation_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE annotation_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE annotation_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY annotations_self ON annotation_documents USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
CREATE POLICY annotation_operations_self ON annotation_operations USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
CREATE FUNCTION remove_deleted_workspace_annotations() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN DELETE FROM annotation_documents WHERE workspace_id=NEW.id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER deleted_workspace_annotations AFTER UPDATE OF deleted_at ON workspaces FOR EACH ROW EXECUTE FUNCTION remove_deleted_workspace_annotations();
REVOKE ALL ON FUNCTION remove_deleted_workspace_annotations() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'confirm_question_v1(uuid,uuid,text)','EXECUTE') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON annotation_documents,annotation_operations TO %I',r.rolname);
 END LOOP;
END $$;
