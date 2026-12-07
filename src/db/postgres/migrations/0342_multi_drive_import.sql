ALTER TABLE drive_connections ADD COLUMN provider text NOT NULL DEFAULT 'quark';
ALTER TABLE drive_connections DROP CONSTRAINT drive_connections_pkey;
ALTER TABLE drive_connections ADD PRIMARY KEY (learner_id, provider);
ALTER TABLE drive_login_sessions ADD COLUMN provider text NOT NULL DEFAULT 'quark';
ALTER TABLE drive_share_snapshots ADD COLUMN provider text NOT NULL DEFAULT 'quark';
ALTER TABLE drive_import_files ADD COLUMN provider text NOT NULL DEFAULT 'quark';
ALTER TABLE drive_import_files ALTER COLUMN connection_id DROP NOT NULL;

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['drive_connections','drive_login_sessions','drive_share_snapshots','drive_import_files'] LOOP
  EXECUTE format('ALTER TABLE %I ADD CONSTRAINT drive_provider CHECK (provider IN (''quark'',''baidu'',''aliyun'',''pan123'',''google'',''onedrive'',''dropbox''))', t);
 END LOOP;
END $$;

ALTER POLICY drive_worker_connection ON drive_connections USING (
 app_current_user_id() IS NULL AND learner_id=app_current_learner_id() AND EXISTS (
  SELECT 1 FROM drive_import_files f JOIN course_jobs j ON j.id=f.job_id
  WHERE f.learner_id=drive_connections.learner_id AND f.connection_id=drive_connections.id
   AND f.provider=drive_connections.provider AND j.state='running' AND j.lease_until>now()
   AND f.workspace_id=app_current_workspace_id() AND learning_data_workspace_available(f.workspace_id,f.learner_id)
 )
);
ALTER POLICY drive_worker_snapshot ON drive_share_snapshots USING (
 app_current_user_id() IS NULL AND learner_id=app_current_learner_id() AND EXISTS (
  SELECT 1 FROM drive_import_files f JOIN course_jobs j ON j.id=f.job_id
  WHERE f.snapshot_id=drive_share_snapshots.id AND f.provider=drive_share_snapshots.provider
   AND j.state='running' AND j.lease_until>now() AND f.workspace_id=app_current_workspace_id()
   AND learning_data_workspace_available(f.workspace_id,f.learner_id)
 )
);
CREATE INDEX drive_login_owner_provider ON drive_login_sessions(learner_id,provider);

CREATE POLICY drive_worker_connection_refresh ON drive_connections FOR UPDATE USING (
 app_current_user_id() IS NULL AND learner_id=app_current_learner_id() AND EXISTS (
  SELECT 1 FROM drive_import_files f JOIN course_jobs j ON j.id=f.job_id
  WHERE f.connection_id=drive_connections.id AND f.provider=drive_connections.provider
   AND f.learner_id=drive_connections.learner_id AND f.workspace_id=app_current_workspace_id()
   AND j.state='running' AND j.lease_until>now() AND learning_data_workspace_available(f.workspace_id,f.learner_id)
 )
) WITH CHECK (
 app_current_user_id() IS NULL AND learner_id=app_current_learner_id() AND EXISTS (
  SELECT 1 FROM drive_import_files f JOIN course_jobs j ON j.id=f.job_id
  WHERE f.connection_id=drive_connections.id AND f.provider=drive_connections.provider
   AND f.learner_id=drive_connections.learner_id AND f.workspace_id=app_current_workspace_id()
   AND j.state='running' AND j.lease_until>now() AND learning_data_workspace_available(f.workspace_id,f.learner_id)
 )
);
