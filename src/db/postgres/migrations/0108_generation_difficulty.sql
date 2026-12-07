-- NULL preserves requests created before difficulty selection existed.
ALTER TABLE question_generation_requests ADD COLUMN difficulty smallint CHECK (difficulty IN (1,3,5));
ALTER TABLE flashcard_generation_requests ADD COLUMN difficulty smallint CHECK (difficulty IN (1,3,5));

CREATE FUNCTION set_generation_difficulty_v1(p_job uuid,p_difficulty integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; affected integer;
BEGIN
 IF p_difficulty IS NULL OR p_difficulty NOT IN (1,3,5) THEN RAISE EXCEPTION 'invalid_generation_difficulty'; END IF;
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 IF NOT FOUND OR j.workspace_id IS DISTINCT FROM app_current_workspace_id()
 OR j.learner_id IS DISTINCT FROM app_current_learner_id()
 OR j.state<>'queued' OR j.attempt<>0 THEN RAISE EXCEPTION 'generation_difficulty_unavailable'; END IF;
 PERFORM 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=j.workspace_id AND m.learner_id=j.learner_id
 AND m.role IN ('owner','editor') AND w.deleted_at IS NULL FOR SHARE OF m,w;
 IF NOT FOUND THEN RAISE EXCEPTION 'generation_difficulty_forbidden'; END IF;
 IF j.type='question.generate' THEN
  UPDATE question_generation_requests SET difficulty=p_difficulty WHERE job_id=p_job AND (difficulty IS NULL OR difficulty=p_difficulty);
 ELSIF j.type='flashcards.generate' THEN
  UPDATE flashcard_generation_requests SET difficulty=p_difficulty WHERE job_id=p_job AND (difficulty IS NULL OR difficulty=p_difficulty);
 ELSE RAISE EXCEPTION 'generation_difficulty_unavailable'; END IF;
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected<>1 THEN RAISE EXCEPTION 'generation_difficulty_conflict'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION set_generation_difficulty_v1(uuid,integer) FROM PUBLIC;

-- Preserve the existing source and consent guards in the original loaders.
ALTER FUNCTION load_question_generation_input_v1(uuid) RENAME TO load_question_generation_input_base_difficulty_v1;
CREATE FUNCTION load_question_generation_input_v1(p_job_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; selected smallint;
BEGIN
 result:=load_question_generation_input_base_difficulty_v1(p_job_id);
 SELECT difficulty INTO selected FROM question_generation_requests WHERE job_id=p_job_id;
 RETURN result || jsonb_strip_nulls(jsonb_build_object('difficulty',selected));
END;
$$;
REVOKE ALL ON FUNCTION load_question_generation_input_v1(uuid) FROM PUBLIC;
ALTER FUNCTION load_flashcard_generation_v1(uuid) RENAME TO load_flashcard_generation_base_difficulty_v1;
CREATE FUNCTION load_flashcard_generation_v1(p_job uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; selected smallint;
BEGIN
 result:=load_flashcard_generation_base_difficulty_v1(p_job);
 SELECT difficulty INTO selected FROM flashcard_generation_requests WHERE job_id=p_job;
 RETURN result || jsonb_strip_nulls(jsonb_build_object('difficulty',selected));
END;
$$;
REVOKE ALL ON FUNCTION load_flashcard_generation_v1(uuid) FROM PUBLIC;

-- Carry forward only explicitly authorized runtime roles.
DO $$
DECLARE r record;
BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper LOOP
  IF has_function_privilege(r.rolname,'load_question_generation_input_base_difficulty_v1(uuid)','EXECUTE') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION load_question_generation_input_v1(uuid) TO %I',r.rolname);
  END IF;
  IF has_function_privilege(r.rolname,'load_flashcard_generation_base_difficulty_v1(uuid)','EXECUTE') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION load_flashcard_generation_v1(uuid) TO %I',r.rolname);
  END IF;
  IF EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname IN ('schedule_question_generation_v2','prepare_flashcard_generation_v1')
   AND has_function_privilege(r.rolname,p.oid,'EXECUTE')) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION set_generation_difficulty_v1(uuid,integer) TO %I',r.rolname);
  END IF;
 END LOOP;
END;
$$;
