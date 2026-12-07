-- Keep the ordinary artifact lifecycle authoritative for chapter bodies too.
CREATE FUNCTION erase_note_chapters_v1() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF OLD.body->>'noteLayout' IS DISTINCT FROM 'chapters-v1' THEN RETURN OLD;END IF;
 PERFORM energy_work_finish_v1('course',OLD.id,false);
 DELETE FROM course_artifact_versions WHERE artifact_id=OLD.id OR artifact_id IN(SELECT chapter_id FROM course_note_chapters WHERE root_id=OLD.id);
 UPDATE course_jobs SET result=NULL WHERE result=OLD.id OR result IN(SELECT chapter_id FROM course_note_chapters WHERE root_id=OLD.id);
 DELETE FROM course_jobs WHERE id=OLD.id;
 DELETE FROM course_notebooks WHERE learner_id=OLD.learner_id AND id::text IN(
  SELECT body->>'notebookId' FROM course_artifacts WHERE id=OLD.id OR id IN(SELECT chapter_id FROM course_note_chapters WHERE root_id=OLD.id));
 DELETE FROM course_artifacts WHERE id IN(SELECT chapter_id FROM course_note_chapters WHERE root_id=OLD.id);
 RETURN OLD;
END $$;
CREATE TRIGGER erase_note_chapters BEFORE DELETE ON course_artifacts FOR EACH ROW EXECUTE FUNCTION erase_note_chapters_v1();
REVOKE ALL ON FUNCTION erase_note_chapters_v1() FROM PUBLIC;
ALTER TABLE course_artifacts ADD CONSTRAINT chapter_body_size CHECK(body->>'summaryRootId' IS NULL OR octet_length(body::text)<=1500000) NOT VALID;

CREATE FUNCTION energy_note_delivery_v1(p_source text,p_id uuid,p_chars bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;BEGIN
 IF p_source NOT IN('course','work') OR p_chars NOT BETWEEN 0 AND 2400000 THEN RAISE EXCEPTION 'invalid_energy_work';END IF;
 SELECT e.* INTO r FROM energy_work_links l JOIN energy_requests e ON e.id=l.request_id
 WHERE l.source=p_source AND l.resource_id=p_id AND l.learner_id=app_current_learner_id();
 IF NOT FOUND OR EXISTS(SELECT 1 FROM energy_usage_requests WHERE request_id=r.id) THEN RETURN;END IF;
 IF p_source='work' THEN PERFORM energy_work_finish_v1(p_source,p_id,true);RETURN;END IF;
 PERFORM energy_finish_v1(r.id,greatest(r.delivered_quantity,least(r.authorized_quantity,ceil(p_chars/1000.0)::bigint)),false);
END $$;
REVOKE ALL ON FUNCTION energy_note_delivery_v1(text,uuid,bigint) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_finish_v1(text,uuid,boolean)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_note_delivery_v1(text,uuid,bigint) TO %I',r.rolname);
 END LOOP;
END $$;
