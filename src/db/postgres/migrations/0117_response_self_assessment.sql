CREATE TABLE response_assessments (
 response_id uuid PRIMARY KEY REFERENCES responses(id),workspace_id uuid NOT NULL REFERENCES workspaces(id),
 learner_id uuid NOT NULL REFERENCES learners(id), method text NOT NULL CHECK(method='self'),self_evaluation boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE response_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE response_assessments FORCE ROW LEVEL SECURITY;
CREATE POLICY response_assessment_self ON response_assessments FOR ALL USING(learner_id=app_current_learner_id()) WITH CHECK(
 learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM responses r JOIN attempts a ON a.id=r.attempt_id WHERE r.id=response_assessments.response_id AND r.workspace_id=response_assessments.workspace_id AND a.learner_id=app_current_learner_id())
);
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper LOOP
  IF has_table_privilege(r.rolname,'responses','SELECT') THEN
   EXECUTE format('GRANT SELECT,INSERT ON response_assessments TO %I',r.rolname);
  END IF;
 END LOOP;
END $$;
