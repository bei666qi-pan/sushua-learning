-- Raw ASR and its paid checkpoints remain immutable. Corrections are a separate projection.
ALTER TABLE course_sessions ADD COLUMN transcription_context jsonb NOT NULL DEFAULT '{}';
CREATE TABLE audio_transcript_runs (
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL REFERENCES learners(id),
 session_id uuid REFERENCES course_sessions(id) ON DELETE CASCADE,
 document_version_id uuid REFERENCES document_versions(id) ON DELETE CASCADE,
 episode_id uuid REFERENCES course_link_episodes(id) ON DELETE CASCADE,
 source_id uuid GENERATED ALWAYS AS(coalesce(session_id,document_version_id,episode_id)) STORED,
 scope text NOT NULL CHECK(scope IN ('session','document','episode')),
 call_key text NOT NULL CHECK(length(call_key)<=160),
 entry jsonb NOT NULL CHECK(octet_length(entry::text)<=500000),
 result_document_version_id uuid REFERENCES document_versions(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(scope,source_id,call_key),
 CHECK(num_nonnulls(session_id,document_version_id,episode_id)=1),
 CHECK((scope='session')=(session_id IS NOT NULL) AND (scope='document')=(document_version_id IS NOT NULL) AND (scope='episode')=(episode_id IS NOT NULL))
);
CREATE INDEX audio_transcript_result ON audio_transcript_runs(result_document_version_id) WHERE result_document_version_id IS NOT NULL;
ALTER TABLE audio_transcript_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audio_transcript_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY audio_transcript_private ON audio_transcript_runs FOR ALL
 USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))
 WITH CHECK(learner_id=app_current_learner_id() AND (
  (session_id IS NOT NULL AND EXISTS(SELECT 1 FROM course_sessions s WHERE s.id=session_id AND s.workspace_id=audio_transcript_runs.workspace_id AND s.learner_id=app_current_learner_id())) OR
  (episode_id IS NOT NULL AND EXISTS(SELECT 1 FROM course_link_episodes e WHERE e.id=episode_id AND e.workspace_id=audio_transcript_runs.workspace_id AND e.learner_id=app_current_learner_id())) OR
  (document_version_id IS NOT NULL AND EXISTS(SELECT 1 FROM document_versions v JOIN documents d ON d.id=v.document_id JOIN workspaces w ON w.id=d.workspace_id WHERE v.id=document_version_id AND d.workspace_id=audio_transcript_runs.workspace_id AND w.created_by_learner_id=app_current_learner_id() AND d.deleted_at IS NULL))
 ));
CREATE TRIGGER audio_transcript_fence BEFORE INSERT OR UPDATE ON audio_transcript_runs FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_jobs','INSERT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON audio_transcript_runs TO %I',r.rolname);
 END LOOP;
END $$;
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_audio_correction_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;courses jsonb='[]';rows jsonb;op learning_data_operations%ROWTYPE;BEGIN
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_audio_correction_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(e)),'[]'::jsonb) INTO rows FROM audio_transcript_runs e WHERE e.workspace_id=(c->>'id')::uuid AND e.learner_id=op.learner_id;
  courses:=courses||jsonb_build_array(c||jsonb_build_object('records',coalesce(c->'records','{}')||jsonb_build_object('audio_transcript_runs',rows)));
 END LOOP;
 RETURN result||jsonb_build_object('courses',courses);
END $$;
REVOKE ALL ON FUNCTION snapshot_learning_data_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'snapshot_learning_data_before_audio_correction_v1(uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION snapshot_learning_data_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;

-- Enrich only already-authorized worker snapshots. Restricted workers need no
-- new table access, and no caller-supplied term list reaches generation.
CREATE FUNCTION transcript_generation_terms_v1(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s jsonb;items jsonb='[]';terms jsonb;version_id uuid;BEGIN
 FOR s IN SELECT value FROM jsonb_array_elements(p_input->'sources') LOOP
  version_id:=nullif(s->>'documentVersionId','')::uuid;
  IF version_id IS NULL THEN SELECT document_version_id INTO version_id FROM blocks WHERE id=(s->>'id')::uuid AND workspace_id=(p_input->>'workspaceId')::uuid;END IF;
  SELECT jsonb_agg(DISTINCT term) INTO terms FROM audio_transcript_runs r
   CROSS JOIN LATERAL jsonb_array_elements_text((CASE WHEN r.call_key LIKE 'terms-v1:result:%' AND r.entry->>'state'='received' THEN (r.entry->'response'->>'reply')::jsonb ELSE '{}'::jsonb END)->'unresolved') term
   WHERE r.result_document_version_id=version_id AND r.workspace_id=(p_input->>'workspaceId')::uuid AND r.learner_id=(p_input->>'learnerId')::uuid
    AND r.call_key LIKE 'terms-v1:result:%' AND r.entry->>'state'='received'
    AND position(term in coalesce(s->>'sourceQuote',s->>'text',''))>0;
  items:=items||jsonb_build_array(CASE WHEN terms IS NULL THEN s ELSE s||jsonb_build_object('uncertainTerms',terms) END);
 END LOOP;
 RETURN p_input||jsonb_build_object('sources',items);
END $$;
REVOKE ALL ON FUNCTION transcript_generation_terms_v1(jsonb) FROM PUBLIC;
ALTER FUNCTION load_question_generation_input_v1(uuid) RENAME TO load_question_before_transcript_terms_v1;
CREATE FUNCTION load_question_generation_input_v1(p_job uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT transcript_generation_terms_v1(load_question_before_transcript_terms_v1(p_job));
$$;
ALTER FUNCTION load_flashcard_generation_v1(uuid) RENAME TO load_flashcard_before_transcript_terms_v1;
CREATE FUNCTION load_flashcard_generation_v1(p_job uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT transcript_generation_terms_v1(load_flashcard_before_transcript_terms_v1(p_job));
$$;
REVOKE ALL ON FUNCTION load_question_generation_input_v1(uuid),load_flashcard_generation_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper LOOP
  IF has_function_privilege(r.rolname,'load_question_before_transcript_terms_v1(uuid)','EXECUTE') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION load_question_generation_input_v1(uuid) TO %I',r.rolname);END IF;
  IF has_function_privilege(r.rolname,'load_flashcard_before_transcript_terms_v1(uuid)','EXECUTE') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION load_flashcard_generation_v1(uuid) TO %I',r.rolname);END IF;
 END LOOP;
END $$;
