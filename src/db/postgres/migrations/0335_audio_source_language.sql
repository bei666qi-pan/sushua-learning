-- NULL preserves the original provider policy for pre-existing/native tasks.
DO $$ DECLARE relation text; BEGIN
 FOREACH relation IN ARRAY ARRAY['jobs','course_jobs','course_sessions','course_work_items','course_link_batches'] LOOP
  EXECUTE format('ALTER TABLE %I ADD COLUMN audio_source_language text CHECK (audio_source_language IN (''auto'',''zh'',''en'',''ja'',''ko'',''es''))',relation);
  EXECUTE format('ALTER TABLE %I ALTER COLUMN audio_source_language SET DEFAULT nullif(current_setting(''app.audio_source_language'',true),'''')',relation);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION inherit_course_work_language_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 SELECT s.output_locale,s.audio_source_language INTO NEW.output_locale,NEW.audio_source_language FROM course_sessions s WHERE s.id=NEW.session_id AND s.workspace_id=NEW.workspace_id AND s.learner_id=NEW.learner_id;
 IF NEW.output_locale IS NULL THEN RAISE EXCEPTION 'course_session_language_missing'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION inherit_link_job_language_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE inherited text; source_language text;
BEGIN
 IF NEW.kind='link' AND NEW.input->>'episodeId' IS NOT NULL THEN
  SELECT b.output_locale,b.audio_source_language INTO inherited,source_language FROM course_link_episodes e JOIN course_link_batches b ON b.id=e.batch_id
  WHERE e.id::text=NEW.input->>'episodeId' AND e.workspace_id=NEW.workspace_id AND e.learner_id=NEW.learner_id;
  IF inherited IS NOT NULL THEN NEW.output_locale:=inherited; NEW.audio_source_language:=source_language; END IF;
 END IF;
 RETURN NEW;
END $$;
