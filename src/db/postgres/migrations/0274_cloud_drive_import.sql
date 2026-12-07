CREATE TABLE drive_connections (
 learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
 id uuid NOT NULL UNIQUE,account_id text NOT NULL,label text NOT NULL,secret text NOT NULL CHECK(octet_length(secret)<32000),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE drive_login_sessions (
 id uuid PRIMARY KEY,learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 secret text,expires_at timestamptz NOT NULL,last_poll_at timestamptz,connected boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE drive_share_snapshots (
 id uuid PRIMARY KEY,learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
 secret text NOT NULL CHECK(octet_length(secret)<4000000),expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE drive_import_files (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,learner_id uuid NOT NULL REFERENCES learners(id),
 snapshot_id uuid NOT NULL REFERENCES drive_share_snapshots(id),connection_id uuid NOT NULL,source_id text NOT NULL,name text NOT NULL,
 settings jsonb NOT NULL,enhanced_recognition boolean NOT NULL DEFAULT false,request_key text NOT NULL,input_hash text NOT NULL,
 state text NOT NULL DEFAULT 'waiting',job_id uuid UNIQUE REFERENCES course_jobs(id) ON DELETE CASCADE,
 document_version_id uuid,checkpoint jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(learner_id,request_key,source_id),CHECK(state IN('waiting','queued','saving','saved','complete'))
);
CREATE INDEX drive_import_pending ON drive_import_files(state,created_at);
CREATE INDEX drive_import_owner ON drive_import_files(learner_id,created_at DESC);
DO $$ DECLARE t text;r record;BEGIN
 FOREACH t IN ARRAY ARRAY['drive_connections','drive_login_sessions','drive_share_snapshots','drive_import_files'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY drive_owner ON %I FOR ALL USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM learners l WHERE l.id=learner_id AND l.user_id=app_current_user_id())) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM learners l WHERE l.id=learner_id AND l.user_id=app_current_user_id()))',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_jobs','SELECT') LOOP
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO %I',t,r.rolname);
  END LOOP;
 END LOOP;
END $$;
-- Workers have a verified learner but no browser user context. Authorize only
-- rows in the live workspace; account credentials are read, never modified.
CREATE POLICY drive_worker_connection ON drive_connections FOR SELECT USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM drive_import_files f JOIN course_jobs j ON j.id=f.job_id WHERE f.learner_id=drive_connections.learner_id AND f.connection_id=drive_connections.id AND j.state='running' AND j.lease_until>now() AND f.workspace_id=app_current_workspace_id() AND learning_data_workspace_available(f.workspace_id,f.learner_id)));
CREATE POLICY drive_worker_snapshot ON drive_share_snapshots FOR SELECT USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM drive_import_files f JOIN course_jobs j ON j.id=f.job_id WHERE f.snapshot_id=drive_share_snapshots.id AND j.state='running' AND j.lease_until>now() AND f.workspace_id=app_current_workspace_id() AND learning_data_workspace_available(f.workspace_id,f.learner_id)));
CREATE POLICY drive_worker_file ON drive_import_files FOR ALL USING(learner_id=app_current_learner_id() AND workspace_id=app_current_workspace_id() AND learning_data_workspace_available(workspace_id,learner_id)) WITH CHECK(learner_id=app_current_learner_id() AND workspace_id=app_current_workspace_id() AND learning_data_workspace_available(workspace_id,learner_id));
CREATE POLICY drive_file_fence ON drive_import_files AS RESTRICTIVE FOR SELECT USING(learning_data_workspace_available(workspace_id,app_current_learner_id()));
CREATE TRIGGER drive_write_fence BEFORE INSERT OR UPDATE ON drive_import_files FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();

CREATE FUNCTION dispatch_drive_imports_v1() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE pending record;n integer;active integer;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('drive-import-dispatch')) THEN RETURN;END IF;
 UPDATE course_jobs j SET state='queued',lease_token=NULL,lease_until=NULL,updated_at=now()
 FROM drive_import_files f WHERE f.job_id=j.id AND j.state='running' AND j.lease_until<now() AND f.state<>'complete' AND learning_data_workspace_available(f.workspace_id,f.learner_id);
 FOR pending IN SELECT f.* FROM drive_import_files f JOIN workspaces w ON w.id=f.workspace_id WHERE f.state='waiting' AND w.deleted_at IS NULL AND learning_data_workspace_available(f.workspace_id,f.learner_id) AND NOT EXISTS(SELECT 1 FROM learners l JOIN account_access u ON u.user_id=l.user_id WHERE l.id=f.learner_id AND u.banned) ORDER BY f.created_at LIMIT 100 LOOP
  PERFORM pg_advisory_xact_lock(hashtext('course-budget:'||pending.learner_id::text));
  SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now())),count(*) FILTER(WHERE state IN('queued','running')) INTO n,active FROM course_jobs WHERE learner_id=pending.learner_id;
  IF n>=30 OR active>=3 THEN CONTINUE;END IF;
  INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES(pending.id,pending.workspace_id,pending.learner_id,'link',jsonb_build_object('driveFileId',pending.id),'drive:'||pending.id::text,'drive:'||pending.id::text) ON CONFLICT(id) DO NOTHING;
  UPDATE drive_import_files SET job_id=id,state='queued',updated_at=now() WHERE id=pending.id;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION dispatch_drive_imports_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_lane_v4(text)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION dispatch_drive_imports_v1() TO %I',r.rolname);END LOOP;
END $$;
