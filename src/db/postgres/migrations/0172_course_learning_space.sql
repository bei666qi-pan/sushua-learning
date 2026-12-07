-- Additive course resources. Workspace, source, question and review identities remain unchanged.
ALTER TABLE workspaces ADD COLUMN course_archived_at timestamptz;
CREATE TABLE course_artifacts (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), learner_id uuid NOT NULL REFERENCES learners(id),
 kind text NOT NULL CHECK(kind IN ('note','plan','conversation','recording','audio','game','source')),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 200), body jsonb NOT NULL DEFAULT '{}',
 version integer NOT NULL DEFAULT 1 CHECK(version>0), created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,id), CHECK(octet_length(body::text)<=2000000)
);
CREATE INDEX course_artifacts_workspace ON course_artifacts(workspace_id,learner_id,kind,updated_at DESC);
CREATE TABLE course_artifact_versions (
 artifact_id uuid NOT NULL REFERENCES course_artifacts(id), version integer NOT NULL,
 workspace_id uuid NOT NULL, learner_id uuid NOT NULL, title text NOT NULL, body jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(artifact_id,version)
);
CREATE FUNCTION course_artifact_history_v1() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 INSERT INTO course_artifact_versions(artifact_id,version,workspace_id,learner_id,title,body) VALUES(NEW.id,NEW.version,NEW.workspace_id,NEW.learner_id,NEW.title,NEW.body);
 RETURN NEW;
END $$;
CREATE TRIGGER course_artifact_history AFTER INSERT OR UPDATE ON course_artifacts FOR EACH ROW EXECUTE FUNCTION course_artifact_history_v1();
CREATE TABLE course_jobs (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 kind text NOT NULL CHECK(kind IN ('note','chat','audio','link','recording')),input jsonb NOT NULL,input_hash text NOT NULL,
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 200),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','complete','failed','cancelled')),
 attempt integer NOT NULL DEFAULT 0,lease_token uuid,lease_until timestamptz,
 result uuid REFERENCES course_artifacts(id),error text,usage jsonb,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(learner_id,workspace_id,request_key)
);
CREATE INDEX course_jobs_claim ON course_jobs(state,created_at);
CREATE INDEX course_jobs_learner ON course_jobs(learner_id,created_at);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['course_artifacts','course_artifact_versions','course_jobs'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY course_private ON %I FOR ALL USING (learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK (learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))',t);
 END LOOP;
END $$;
-- Only the existing worker roles receive queue-wide claim privileges.
CREATE FUNCTION claim_course_job_v1() RETURNS SETOF course_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target uuid;
BEGIN
 UPDATE course_jobs SET state='failed',error='worker_interrupted',updated_at=now() WHERE state='running' AND lease_until<now();
 SELECT j.id INTO target FROM course_jobs j JOIN workspaces w ON w.id=j.workspace_id
 WHERE j.state='queued' AND w.deleted_at IS NULL AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=j.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 ORDER BY j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1;
 RETURN QUERY UPDATE course_jobs SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '15 minutes',updated_at=now() WHERE id=target RETURNING *;
END $$;
REVOKE ALL ON FUNCTION claim_course_job_v1() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'workspaces','SELECT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON course_artifacts,course_jobs TO %I',r.rolname);
  EXECUTE format('GRANT SELECT,INSERT ON course_artifact_versions TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_job_v2(uuid,integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_course_job_v1() TO %I',r.rolname);
 END LOOP;
END $$;
