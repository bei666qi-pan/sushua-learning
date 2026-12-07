-- Language is a preference; access region is an observation, never nationality.
CREATE TABLE learner_language_preferences (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 ui_locale text NOT NULL CHECK(ui_locale IN('zh-CN','en')),
 content_locale text NOT NULL CHECK(content_locale IN('auto','zh-CN','en')),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE learner_access_regions (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 country_code text CHECK(country_code ~ '^[A-Z]{2}$'),
 region_source text CHECK(region_source='db-ip-lite'),
 region_observed_at timestamptz,
 ui_locale text CHECK(ui_locale IN('zh-CN','en')),
 language_observed_at timestamptz,
 CHECK((country_code IS NULL)=(region_observed_at IS NULL)),
 CHECK((country_code IS NULL)=(region_source IS NULL))
);
CREATE INDEX learner_access_regions_country ON learner_access_regions(country_code,learner_id);
ALTER TABLE learner_language_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_language_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE learner_access_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_access_regions FORCE ROW LEVEL SECURITY;
CREATE POLICY language_self ON learner_language_preferences USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
CREATE POLICY region_self ON learner_access_regions USING(learner_id=app_current_learner_id()) WITH CHECK(learner_id=app_current_learner_id());
REVOKE ALL ON learner_language_preferences,learner_access_regions FROM PUBLIC;

CREATE FUNCTION read_language_preferences_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH RECURSIVE members AS (
  SELECT id FROM learners WHERE id=app_current_learner_id()
  UNION SELECT l.id FROM learners l JOIN members m ON l.merged_into_id=m.id
 )
 SELECT jsonb_build_object('uiLocale',p.ui_locale,'contentLocale',p.content_locale)
 FROM learner_language_preferences p JOIN members m ON m.id=p.learner_id
 ORDER BY (p.learner_id=app_current_learner_id()) DESC,p.updated_at DESC,p.learner_id LIMIT 1
$$;
CREATE FUNCTION save_language_preferences_v1(p_ui text,p_content text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF app_current_learner_id() IS NULL OR p_ui IS NULL OR p_ui NOT IN('zh-CN','en') OR p_content IS NULL OR p_content NOT IN('auto','zh-CN','en')
 OR NOT EXISTS(SELECT 1 FROM learners WHERE id=app_current_learner_id() AND merged_into_id IS NULL) THEN RAISE EXCEPTION 'invalid_language_preferences'; END IF;
 INSERT INTO learner_language_preferences(learner_id,ui_locale,content_locale) VALUES(app_current_learner_id(),p_ui,p_content)
 ON CONFLICT(learner_id) DO UPDATE SET ui_locale=excluded.ui_locale,content_locale=excluded.content_locale,updated_at=clock_timestamp();
END $$;
CREATE FUNCTION record_access_region_v1(p_country text,p_locale text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF app_current_learner_id() IS NULL OR (p_country IS NOT NULL AND p_country !~ '^[A-Z]{2}$') OR (p_locale IS NOT NULL AND p_locale NOT IN('zh-CN','en')) THEN RAISE EXCEPTION 'invalid_access_region'; END IF;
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
CREATE FUNCTION console_access_regions_v1() RETURNS TABLE(learner_id uuid,region text,country_code text,source text,observed_at timestamptz,ui_locale text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH ids AS MATERIALIZED(SELECT * FROM console_identities_v1()), countries AS (
  SELECT DISTINCT ON(i.canonical_id) i.canonical_id,r.country_code,r.region_source,r.region_observed_at
  FROM ids i JOIN learner_access_regions r ON r.learner_id=i.id WHERE r.country_code IS NOT NULL
  ORDER BY i.canonical_id,r.region_observed_at DESC,r.learner_id
 ), languages AS (
  SELECT DISTINCT ON(i.canonical_id) i.canonical_id,r.ui_locale
  FROM ids i JOIN learner_access_regions r ON r.learner_id=i.id WHERE r.ui_locale IS NOT NULL
  ORDER BY i.canonical_id,r.language_observed_at DESC,r.learner_id
 )
 SELECT i.canonical_id,CASE WHEN c.country_code='CN' THEN 'domestic' WHEN c.country_code IS NOT NULL THEN 'overseas' ELSE 'unknown' END,
 c.country_code,c.region_source,c.region_observed_at,l.ui_locale
 FROM (SELECT DISTINCT canonical_id FROM ids) i LEFT JOIN countries c USING(canonical_id) LEFT JOIN languages l USING(canonical_id)
$$;

-- Extend the existing population projection, preserving its ordering and identity rules.
DO $$ DECLARE definition text; boundary text; BEGIN
 definition:=pg_get_functiondef('admin_presence_before_account_usage_v1(text,integer,text,integer)'::regprocedure);
 definition:=replace(definition,'admin_presence_before_account_usage_v1(p_state text, p_page integer, p_learner text, p_days integer)',
  'admin_presence_region_base_v1(p_state text, p_page integer, p_learner text, p_days integer, p_region text)');
 boundary:='SELECT * FROM people WHERE CASE p_state';
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'presence_region_boundary_missing'; END IF;
 definition:=replace(definition,'WITH people AS MATERIALIZED(', 'WITH regions AS MATERIALIZED(SELECT * FROM console_access_regions_v1()), people AS MATERIALIZED(');
 definition:=replace(definition,'FROM people WHERE online','FROM people WHERE (p_region=''all'' OR learner_id IN(SELECT r.learner_id FROM regions r WHERE r.region=p_region)) AND online');
 definition:=replace(definition,'FROM people WHERE last_seen_at','FROM people WHERE (p_region=''all'' OR learner_id IN(SELECT r.learner_id FROM regions r WHERE r.region=p_region)) AND last_seen_at');
 definition:=replace(definition,boundary,'SELECT * FROM people WHERE (p_region=''all'' OR learner_id IN(SELECT r.learner_id FROM regions r WHERE r.region=p_region)) AND CASE p_state');
 IF position('admin_presence_region_base_v1' IN definition)=0 THEN RAISE EXCEPTION 'presence_region_signature_missing'; END IF;
 EXECUTE definition;
END $$;
CREATE FUNCTION admin_presence_region_v1(p_state text,p_page integer,p_learner text,p_days integer,p_region text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_region IS NULL OR p_region NOT IN('all','domestic','overseas','unknown') THEN RAISE EXCEPTION 'invalid_presence_region'; END IF;
 result:=admin_presence_region_base_v1(p_state,p_page,p_learner,p_days,p_region);
 RETURN result||jsonb_build_object('items',coalesce((
  SELECT jsonb_agg(item||jsonb_build_object('accountUsage',console_account_usage_v1(n.learner_id,p_days),'observation',console_observation_label_v1(n.learner_id),'energy',CASE WHEN a.id IS NOT NULL THEN energy_snapshot_for_v1(a.id) END,'banned',coalesce(access.banned,false),
    'accessRegion',jsonb_build_object('region',coalesce(r.region,'unknown'),'countryCode',r.country_code,'source',r.source,'observedAt',r.observed_at,'uiLocale',r.ui_locale)) ORDER BY ordinal)
  FROM jsonb_array_elements(result->'items') WITH ORDINALITY t(item,ordinal)
  JOIN learner_observation_names n ON 'u'||n.number=item->>'ref'
  LEFT JOIN learners learner ON learner.id=n.learner_id
  LEFT JOIN energy_accounts a ON a.learner_id=learner.id
  LEFT JOIN account_access access ON access.user_id=learner.user_id
  LEFT JOIN console_access_regions_v1() r ON r.learner_id=n.learner_id
 ),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION read_language_preferences_v1(),save_language_preferences_v1(text,text),record_access_region_v1(text,text),console_access_regions_v1(),admin_presence_region_base_v1(text,integer,text,integer,text),admin_presence_region_v1(text,integer,text,integer,text) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'record_activity_v1()','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION read_language_preferences_v1(),save_language_preferences_v1(text,text),record_access_region_v1(text,text) TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION admin_presence_region_v1(text,integer,text,integer,text) TO %I',r.rolname);
 END LOOP;
END $$;
