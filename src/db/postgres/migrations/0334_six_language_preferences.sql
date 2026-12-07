-- Extend the existing language contracts without changing applied migrations.
ALTER TABLE learner_language_preferences DROP CONSTRAINT learner_language_preferences_ui_locale_check;
ALTER TABLE learner_language_preferences ADD CONSTRAINT learner_language_preferences_ui_locale_check CHECK (ui_locale IN ('zh-CN','zh-Hant','en','ja','ko','es'));
ALTER TABLE learner_language_preferences DROP CONSTRAINT learner_language_preferences_content_locale_check;
ALTER TABLE learner_language_preferences ADD CONSTRAINT learner_language_preferences_content_locale_check CHECK (content_locale IN ('auto','zh-CN','zh-Hant','en','ja','ko','es'));
ALTER TABLE learner_access_regions DROP CONSTRAINT learner_access_regions_ui_locale_check;
ALTER TABLE learner_access_regions ADD CONSTRAINT learner_access_regions_ui_locale_check CHECK (ui_locale IN ('zh-CN','zh-Hant','en','ja','ko','es'));

DO $$ DECLARE relation text; BEGIN
 FOREACH relation IN ARRAY ARRAY['jobs','learning_preparations','course_jobs','course_sessions','course_work_items','course_link_batches'] LOOP
  EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I',relation,relation||'_output_locale_check');
  EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (output_locale IN (''zh-CN'',''zh-Hant'',''en'',''ja'',''ko'',''es''))',relation,relation||'_output_locale_check');
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION save_language_preferences_v1(p_ui text,p_content text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF app_current_learner_id() IS NULL OR p_ui IS NULL OR p_ui NOT IN ('zh-CN','zh-Hant','en','ja','ko','es')
 OR p_content IS NULL OR p_content NOT IN ('auto','zh-CN','zh-Hant','en','ja','ko','es')
 OR NOT EXISTS(SELECT 1 FROM learners WHERE id=app_current_learner_id() AND merged_into_id IS NULL) THEN RAISE EXCEPTION 'invalid_language_preferences'; END IF;
 INSERT INTO learner_language_preferences(learner_id,ui_locale,content_locale) VALUES(app_current_learner_id(),p_ui,p_content)
 ON CONFLICT(learner_id) DO UPDATE SET ui_locale=excluded.ui_locale,content_locale=excluded.content_locale,updated_at=clock_timestamp();
END $$;

CREATE OR REPLACE FUNCTION record_access_region_v1(p_country text,p_locale text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF app_current_learner_id() IS NULL OR (p_country IS NOT NULL AND p_country !~ '^[A-Z]{2}$') OR (p_locale IS NOT NULL AND p_locale NOT IN ('zh-CN','zh-Hant','en','ja','ko','es')) THEN RAISE EXCEPTION 'invalid_access_region'; END IF;
 IF p_country IS NULL AND p_locale IS NULL THEN RETURN; END IF;
 INSERT INTO learner_access_regions(learner_id,country_code,region_source,region_observed_at,ui_locale,language_observed_at)
 VALUES(app_current_learner_id(),p_country,CASE WHEN p_country IS NOT NULL THEN 'db-ip-lite' END,CASE WHEN p_country IS NOT NULL THEN statement_timestamp() END,p_locale,CASE WHEN p_locale IS NOT NULL THEN statement_timestamp() END)
 ON CONFLICT(learner_id) DO UPDATE SET
 country_code=coalesce(excluded.country_code,learner_access_regions.country_code),
 region_source=coalesce(excluded.region_source,learner_access_regions.region_source),
 region_observed_at=coalesce(excluded.region_observed_at,learner_access_regions.region_observed_at),
 ui_locale=coalesce(excluded.ui_locale,learner_access_regions.ui_locale),
 language_observed_at=coalesce(excluded.language_observed_at,learner_access_regions.language_observed_at);
END $$;
