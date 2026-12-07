CREATE TABLE question_answer_ratings (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  question_id uuid NOT NULL,
  question_version_id uuid NOT NULL,
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  rating text NOT NULL CHECK(rating IN ('accurate','inaccurate')),
  request_key text NOT NULL CHECK(length(btrim(request_key)) BETWEEN 1 AND 180),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(learner_id,question_version_id),
  UNIQUE(learner_id,request_key),
  FOREIGN KEY(workspace_id,question_id) REFERENCES questions(workspace_id,id),
  FOREIGN KEY(workspace_id,question_version_id) REFERENCES question_versions(workspace_id,id)
);
CREATE INDEX question_answer_ratings_workspace_time ON question_answer_ratings(workspace_id,updated_at DESC);
ALTER TABLE question_answer_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_answer_ratings FORCE ROW LEVEL SECURITY;
CREATE POLICY question_answer_rating_self_read ON question_answer_ratings FOR SELECT USING(learner_id=app_current_learner_id() AND workspace_id=app_current_workspace_id());
CREATE POLICY question_answer_rating_self_insert ON question_answer_ratings FOR INSERT WITH CHECK(learner_id=app_current_learner_id() AND workspace_id=app_current_workspace_id());
CREATE POLICY question_answer_rating_self_update ON question_answer_ratings FOR UPDATE USING(learner_id=app_current_learner_id() AND workspace_id=app_current_workspace_id()) WITH CHECK(learner_id=app_current_learner_id() AND workspace_id=app_current_workspace_id());

CREATE FUNCTION rate_question_answer_v1(p_question uuid,p_version uuid,p_rating text,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id(); q questions%ROWTYPE; old question_answer_ratings%ROWTYPE;
BEGIN
  IF actor IS NULL OR w IS NULL OR p_question IS NULL OR p_version IS NULL OR p_rating NOT IN ('accurate','inaccurate') OR p_key IS NULL OR length(btrim(p_key)) NOT BETWEEN 1 AND 180 THEN RAISE EXCEPTION 'invalid_answer_rating'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_management_not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('answer-rating:'||actor::text||':'||p_version::text,0));
  SELECT * INTO q FROM questions WHERE workspace_id=w AND id=p_question AND status<>'archived' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'question_management_not_found'; END IF;
  IF q.current_version_id IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'question_version_conflict'; END IF;
  SELECT * INTO old FROM question_answer_ratings WHERE learner_id=actor AND request_key=btrim(p_key);
  IF FOUND THEN
    IF old.workspace_id<>w OR old.question_id<>p_question OR old.question_version_id<>p_version OR old.rating<>p_rating THEN RAISE EXCEPTION 'answer_rating_idempotency_conflict'; END IF;
    RETURN jsonb_build_object('questionVersionId',p_version,'rating',p_rating,'status','saved');
  END IF;
  SELECT * INTO old FROM question_answer_ratings WHERE learner_id=actor AND question_version_id=p_version FOR UPDATE;
  IF FOUND THEN
    UPDATE question_answer_ratings SET rating=p_rating,request_key=btrim(p_key),updated_at=clock_timestamp() WHERE id=old.id;
  ELSE
    INSERT INTO question_answer_ratings(id,workspace_id,question_id,question_version_id,learner_id,rating,request_key) VALUES(gen_random_uuid(),w,p_question,p_version,actor,p_rating,btrim(p_key));
  END IF;
  RETURN jsonb_build_object('questionVersionId',p_version,'rating',p_rating,'status','saved');
END;
$$;
REVOKE ALL ON FUNCTION rate_question_answer_v1(uuid,uuid,text,text) FROM PUBLIC;

DO $$ DECLARE role_name record; BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'confirm_question_v1(uuid,uuid,text)','EXECUTE') LOOP
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON question_answer_ratings TO %I',role_name.rolname);
    EXECUTE format('GRANT EXECUTE ON FUNCTION rate_question_answer_v1(uuid,uuid,text,text) TO %I',role_name.rolname);
  END LOOP;
END $$;
