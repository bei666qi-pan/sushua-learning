ALTER TABLE course_sessions ADD COLUMN transcript_topic_state jsonb;
ALTER TABLE course_sessions ADD CONSTRAINT transcript_topic_state_object CHECK(
 transcript_topic_state IS NULL OR (jsonb_typeof(transcript_topic_state)='object' AND octet_length(transcript_topic_state::text)<=4194304)
);

CREATE TABLE course_transcript_topic_mutations(
 session_id uuid NOT NULL REFERENCES course_sessions(id) ON DELETE CASCADE,
 mutation_id uuid NOT NULL,
 request_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(session_id,mutation_id)
);
ALTER TABLE course_transcript_topic_mutations ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_transcript_topic_mutations FORCE ROW LEVEL SECURITY;
CREATE POLICY transcript_topic_mutations_private ON course_transcript_topic_mutations FOR ALL
 USING(EXISTS(SELECT 1 FROM course_sessions s JOIN workspaces w ON w.id=s.workspace_id WHERE s.id=session_id AND s.learner_id=app_current_learner_id() AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))
 WITH CHECK(EXISTS(SELECT 1 FROM course_sessions s JOIN workspaces w ON w.id=s.workspace_id WHERE s.id=session_id AND s.learner_id=app_current_learner_id() AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_sessions','UPDATE') LOOP
  EXECUTE format('GRANT SELECT,INSERT,DELETE ON course_transcript_topic_mutations TO %I',r.rolname);
 END LOOP;
END $$;

-- New topic-state consumers keep older workers away from incompatible snapshots.
DO $$ DECLARE definition text;boundary text:='i.state=''queued'' AND i.run_after<=now()';BEGIN
 definition:=pg_get_functiondef('claim_course_work_v1(text)'::regprocedure);
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'transcript_topic_claim_boundary_missing';END IF;
 EXECUTE replace(definition,boundary,boundary||' AND (NOT (i.input ? ''topicProtocol'') OR current_setting(''app.transcript_topic_protocol'',true)=''1'')');
END $$;
CREATE FUNCTION claim_course_work_v8(p_lane text) RETURNS SETOF course_work_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 PERFORM set_config('app.transcript_topic_protocol','1',true);
 RETURN QUERY SELECT * FROM claim_course_work_v7(p_lane);
END $$;
REVOKE ALL ON FUNCTION claim_course_work_v8(text) FROM PUBLIC;
CREATE FUNCTION pending_transcript_topic_regroups_v1() RETURNS TABLE(session_id uuid,workspace_id uuid,learner_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT s.id,s.workspace_id,s.learner_id FROM course_sessions s JOIN workspaces w ON w.id=s.workspace_id
 WHERE s.kind='classroom' AND s.state<>'cancelled' AND w.deleted_at IS NULL
 AND w.created_by_learner_id=s.learner_id AND s.transcript_topic_state->>'regroupWorkId' IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM course_work_items i WHERE i.id=(s.transcript_topic_state->>'regroupWorkId')::uuid)
 ORDER BY s.updated_at LIMIT 4
$$;
REVOKE ALL ON FUNCTION pending_transcript_topic_regroups_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_work_v7(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_work_v8(text) TO %I',r.rolname);
  EXECUTE format('GRANT EXECUTE ON FUNCTION pending_transcript_topic_regroups_v1() TO %I',r.rolname);
 END LOOP;
END $$;
