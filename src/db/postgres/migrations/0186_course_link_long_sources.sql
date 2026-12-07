-- Longer online lessons retain the same validated millisecond source ranges.
ALTER TABLE blocks DROP CONSTRAINT blocks_source_time_range;
ALTER TABLE blocks ADD CONSTRAINT blocks_source_time_range CHECK(
 (source_start_ms IS NULL AND source_end_ms IS NULL) OR
 (source_start_ms IS NOT NULL AND source_end_ms IS NOT NULL AND source_start_ms>=0 AND source_end_ms>source_start_ms AND source_end_ms<=86400000)
);
-- Even an import that has not yet acquired a job must be erased with its course.
CREATE FUNCTION erase_course_link_manifests_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 DELETE FROM course_link_episodes WHERE workspace_id=NEW.workspace_id AND learner_id=NEW.learner_id;
 DELETE FROM course_link_batches WHERE workspace_id=NEW.workspace_id AND learner_id=NEW.learner_id;
 DELETE FROM course_link_snapshots WHERE workspace_id=NEW.workspace_id AND learner_id=NEW.learner_id;
 RETURN NEW;
END $$;
CREATE TRIGGER course_link_erased AFTER INSERT ON learning_data_erased_courses FOR EACH ROW EXECUTE FUNCTION erase_course_link_manifests_v1();
