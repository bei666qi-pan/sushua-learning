CREATE TABLE course_notebooks (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 recording_id uuid REFERENCES course_artifacts(id) ON DELETE SET NULL,
 cards jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(cards)='array' AND jsonb_array_length(cards)<=200),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX course_notebooks_owner ON course_notebooks(workspace_id,learner_id);
ALTER TABLE course_notebooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_notebooks FORCE ROW LEVEL SECURITY;
CREATE TRIGGER notebooks_data_fence BEFORE INSERT OR UPDATE ON course_notebooks FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();
CREATE POLICY notebooks_self ON course_notebooks USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','SELECT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON course_notebooks TO %I',r.rolname);
 END LOOP;
END $$;

-- Keep the existing erasure transaction and all its fencing checks.
CREATE FUNCTION erase_course_notebooks_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 DELETE FROM course_notebooks WHERE learner_id=OLD.learner_id AND workspace_id=OLD.workspace_id AND recording_id=OLD.id;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION erase_course_notebooks_v1() FROM PUBLIC;
CREATE TRIGGER erase_recording_notebooks AFTER DELETE ON course_artifacts FOR EACH ROW EXECUTE FUNCTION erase_course_notebooks_v1();

CREATE FUNCTION erase_personal_notebooks_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind='delete' AND NEW.state='complete' AND OLD.state IS DISTINCT FROM NEW.state THEN
  DELETE FROM course_notebooks WHERE learner_id=NEW.learner_id AND (NEW.scope='all' OR workspace_id=ANY(NEW.course_ids));
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION erase_personal_notebooks_v1() FROM PUBLIC;
CREATE TRIGGER erase_personal_notebooks AFTER UPDATE ON learning_data_operations FOR EACH ROW EXECUTE FUNCTION erase_personal_notebooks_v1();

-- Extend the snapshot without replacing the existing source/progress export logic.
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_notebooks_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;op learning_data_operations%ROWTYPE;item jsonb;courses jsonb:='[]';rows jsonb;
BEGIN
 result:=snapshot_learning_data_before_notebooks_v1(p_id);
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 FOR item IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(n)),'[]') INTO rows FROM course_notebooks n WHERE workspace_id=(item->>'id')::uuid AND learner_id=op.learner_id;
  item:=jsonb_set(item,'{records}',(item->'records')||jsonb_build_object('course_notebooks',rows));
  item:=jsonb_set(item,'{notes}',(SELECT coalesce(jsonb_agg(value),'[]') FROM jsonb_array_elements(item->'notes') WHERE coalesce(value->'body'->>'noteRole','')<>'organization-preview'));
  courses:=courses||jsonb_build_array(item);
 END LOOP;
 RETURN jsonb_set(result,'{courses}',courses);
END $$;
REVOKE ALL ON FUNCTION snapshot_learning_data_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'snapshot_learning_data_before_notebooks_v1(uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION snapshot_learning_data_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
