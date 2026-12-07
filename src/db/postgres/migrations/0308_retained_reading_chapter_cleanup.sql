-- Archived chapter leaves retain their historical URLs until the root is erased.
CREATE INDEX course_artifacts_summary_root ON course_artifacts((body->>'summaryRootId')) WHERE body ? 'summaryRootId';
CREATE OR REPLACE FUNCTION erase_note_chapters_v1() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 DELETE FROM course_artifacts WHERE id IN(SELECT chapter_id FROM course_note_chapters WHERE root_id=OLD.id)
  OR (body ? 'summaryRootId' AND body->>'summaryRootId'=OLD.id::text);
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION erase_note_chapters_v1() FROM PUBLIC;
