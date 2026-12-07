-- Existing requests are Chinese; only new requests inherit the request/worker language.
DO $$ DECLARE relation text; BEGIN
 FOREACH relation IN ARRAY ARRAY['jobs','learning_preparations','course_jobs','course_sessions','course_work_items','course_link_batches'] LOOP
  EXECUTE format('ALTER TABLE %I ADD COLUMN output_locale text NOT NULL DEFAULT ''zh-CN'' CHECK(output_locale IN(''zh-CN'',''en''))',relation);
  EXECUTE format('ALTER TABLE %I ALTER COLUMN output_locale SET DEFAULT coalesce(nullif(current_setting(''app.output_locale'',true),''''),''zh-CN'')',relation);
 END LOOP;
END $$;
CREATE FUNCTION inherit_course_work_language_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 SELECT s.output_locale INTO NEW.output_locale FROM course_sessions s WHERE s.id=NEW.session_id AND s.workspace_id=NEW.workspace_id AND s.learner_id=NEW.learner_id;
 IF NEW.output_locale IS NULL THEN RAISE EXCEPTION 'course_session_language_missing'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER course_work_language BEFORE INSERT ON course_work_items FOR EACH ROW EXECUTE FUNCTION inherit_course_work_language_v1();
REVOKE ALL ON FUNCTION inherit_course_work_language_v1() FROM PUBLIC;

-- Link dispatch runs outside an HTTP request. Recover the immutable batch language.
CREATE FUNCTION inherit_link_job_language_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE inherited text;
BEGIN
 IF NEW.kind='link' AND NEW.input->>'episodeId' IS NOT NULL THEN
  SELECT b.output_locale INTO inherited FROM course_link_episodes e JOIN course_link_batches b ON b.id=e.batch_id
  WHERE e.id::text=NEW.input->>'episodeId' AND e.workspace_id=NEW.workspace_id AND e.learner_id=NEW.learner_id;
  IF inherited IS NOT NULL THEN NEW.output_locale:=inherited; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER link_job_language BEFORE INSERT ON course_jobs FOR EACH ROW EXECUTE FUNCTION inherit_link_job_language_v1();
REVOKE ALL ON FUNCTION inherit_link_job_language_v1() FROM PUBLIC;
