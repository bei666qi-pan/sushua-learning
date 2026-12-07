-- Retained chapter URLs and current chapters share the same erasure boundary.
CREATE OR REPLACE FUNCTION erase_note_chapters_v1() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE targets uuid[];BEGIN
 IF OLD.body->>'noteLayout' IS DISTINCT FROM 'chapters-v1' THEN RETURN OLD;END IF;
 SELECT array_agg(id) INTO targets FROM course_artifacts
 WHERE workspace_id=OLD.workspace_id AND learner_id=OLD.learner_id AND
  (id=OLD.id OR body->>'summaryRootId'=OLD.id::text OR id IN(SELECT chapter_id FROM course_note_chapters WHERE root_id=OLD.id));
 PERFORM energy_work_finish_v1('course',OLD.id,false);
 DELETE FROM course_artifact_versions WHERE artifact_id=ANY(targets);
 UPDATE course_jobs SET result=NULL WHERE result=ANY(targets);
 DELETE FROM course_jobs WHERE id=OLD.id;
 DELETE FROM course_notebooks WHERE learner_id=OLD.learner_id AND id::text IN(SELECT body->>'notebookId' FROM course_artifacts WHERE id=ANY(targets));
 DELETE FROM course_artifacts WHERE id=ANY(targets) AND id<>OLD.id;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION erase_note_chapters_v1() FROM PUBLIC;
