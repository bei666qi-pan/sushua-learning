CREATE TABLE question_version_requests (
  workspace_id uuid NOT NULL,
  question_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  request_hash char(64) NOT NULL,
  question_version_id uuid NOT NULL,
  created_by_learner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, question_id, idempotency_key),
  CONSTRAINT question_version_requests_key_length CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  CONSTRAINT question_version_requests_hash_format CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT question_version_requests_question_fk FOREIGN KEY (workspace_id, question_id)
    REFERENCES questions(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT question_version_requests_version_fk FOREIGN KEY (workspace_id, question_id, question_version_id)
    REFERENCES question_versions(workspace_id, question_id, id) ON DELETE RESTRICT,
  CONSTRAINT question_version_requests_actor_fk FOREIGN KEY (workspace_id, created_by_learner_id)
    REFERENCES workspace_members(workspace_id, learner_id) ON DELETE RESTRICT
);
CREATE INDEX question_version_requests_version_idx ON question_version_requests(workspace_id, question_version_id);

ALTER TABLE question_version_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_version_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY question_version_requests_member_select ON question_version_requests FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM workspace_members wm
    WHERE wm.workspace_id = question_version_requests.workspace_id
      AND wm.learner_id = app_current_learner_id()
  )
);
CREATE POLICY question_version_requests_editor_insert ON question_version_requests FOR INSERT WITH CHECK (
  created_by_learner_id = app_current_learner_id()
  AND EXISTS (
    SELECT 1 FROM workspace_members wm
    WHERE wm.workspace_id = question_version_requests.workspace_id
      AND wm.learner_id = app_current_learner_id()
      AND wm.role IN ('owner','editor')
  )
);
