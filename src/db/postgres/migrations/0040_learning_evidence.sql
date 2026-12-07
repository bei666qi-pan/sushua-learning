CREATE TYPE attempt_mode AS ENUM ('practice','exam','review');
CREATE TYPE attempt_status AS ENUM ('active','completed','abandoned');
CREATE TYPE response_correctness AS ENUM ('correct','incorrect','partial','ungraded');

CREATE TABLE attempts (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  mode attempt_mode NOT NULL,
  status attempt_status NOT NULL DEFAULT 'active',
  client_key text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  CONSTRAINT attempts_uuidv7 CHECK (substring(id::text FROM 15 FOR 1)='7'),
  CONSTRAINT attempts_workspace_id_unique UNIQUE (workspace_id,id),
  CONSTRAINT attempts_client_unique UNIQUE (learner_id,client_key),
  CONSTRAINT attempts_member_fk FOREIGN KEY (workspace_id,learner_id) REFERENCES workspace_members(workspace_id,learner_id) ON DELETE RESTRICT
);
CREATE INDEX attempts_learner_started_idx ON attempts(learner_id,started_at DESC,id DESC);
CREATE TABLE responses (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  question_version_id uuid NOT NULL,
  sequence integer NOT NULL CHECK(sequence>=1), response jsonb NOT NULL,
  normalized_response jsonb NOT NULL, correctness response_correctness NOT NULL,
  score numeric NOT NULL CHECK(score>=0), max_score numeric NOT NULL CHECK(max_score>0),
  duration_ms integer NOT NULL DEFAULT 0 CHECK(duration_ms>=0), answered_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT responses_uuidv7 CHECK (substring(id::text FROM 15 FOR 1)='7'),
  CONSTRAINT responses_attempt_sequence_unique UNIQUE(attempt_id,question_version_id,sequence),
  CONSTRAINT responses_workspace_id_unique UNIQUE(workspace_id,id),
  CONSTRAINT responses_attempt_fk FOREIGN KEY(workspace_id,attempt_id) REFERENCES attempts(workspace_id,id) ON DELETE CASCADE,
  CONSTRAINT responses_question_fk FOREIGN KEY(workspace_id,question_version_id) REFERENCES question_versions(workspace_id,id) ON DELETE RESTRICT
);
CREATE INDEX responses_attempt_answered_idx ON responses(attempt_id,answered_at,id);
CREATE TABLE mastery_states (
  workspace_id uuid NOT NULL, learner_id uuid NOT NULL, concept_id uuid NOT NULL,
  probability double precision NOT NULL CHECK(probability>=0 AND probability<=1), evidence_count integer NOT NULL CHECK(evidence_count>=0), last_evidence_at timestamptz, algorithm_version text NOT NULL DEFAULT 'mastery-v1',
  PRIMARY KEY(learner_id,concept_id),
  CONSTRAINT mastery_member_fk FOREIGN KEY(workspace_id,learner_id) REFERENCES workspace_members(workspace_id,learner_id) ON DELETE CASCADE,
  CONSTRAINT mastery_concept_fk FOREIGN KEY(workspace_id,concept_id) REFERENCES concepts(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE mastery_events (
  id uuid PRIMARY KEY, workspace_id uuid NOT NULL, learner_id uuid NOT NULL, concept_id uuid NOT NULL, response_id uuid,
  before_probability double precision NOT NULL, after_probability double precision NOT NULL, evidence_weight double precision NOT NULL, algorithm_version text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mastery_events_uuidv7 CHECK(substring(id::text FROM 15 FOR 1)='7'),
  CONSTRAINT mastery_event_member_fk FOREIGN KEY(workspace_id,learner_id) REFERENCES workspace_members(workspace_id,learner_id) ON DELETE CASCADE,
  CONSTRAINT mastery_event_concept_fk FOREIGN KEY(workspace_id,concept_id) REFERENCES concepts(workspace_id,id) ON DELETE CASCADE,
  CONSTRAINT mastery_event_response_fk FOREIGN KEY(workspace_id,response_id) REFERENCES responses(workspace_id,id) ON DELETE SET NULL (response_id)
);
CREATE INDEX mastery_events_learner_concept_idx ON mastery_events(learner_id,concept_id,occurred_at,id);
CREATE TABLE error_events (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  response_id uuid NOT NULL,
  concept_id uuid,
  error_type text NOT NULL CHECK(length(error_type) BETWEEN 1 AND 100),
  source text NOT NULL CHECK(source IN ('learner','rule','ai')),
  confidence double precision CHECK(confidence IS NULL OR (confidence>=0 AND confidence<=1)),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(details)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT error_events_uuidv7 CHECK(substring(id::text FROM 15 FOR 1)='7'),
  CONSTRAINT error_events_ai_confidence CHECK(source <> 'ai' OR confidence IS NOT NULL),
  CONSTRAINT error_events_response_fk FOREIGN KEY(workspace_id,response_id) REFERENCES responses(workspace_id,id) ON DELETE CASCADE,
  CONSTRAINT error_events_concept_fk FOREIGN KEY(workspace_id,concept_id) REFERENCES concepts(workspace_id,id) ON DELETE SET NULL (concept_id)
);
CREATE INDEX error_events_response_idx ON error_events(response_id,created_at,id);
CREATE INDEX error_events_concept_idx ON error_events(workspace_id,concept_id,created_at,id) WHERE concept_id IS NOT NULL;
ALTER TABLE attempts ENABLE ROW LEVEL SECURITY; ALTER TABLE attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE responses ENABLE ROW LEVEL SECURITY; ALTER TABLE responses FORCE ROW LEVEL SECURITY;
ALTER TABLE mastery_states ENABLE ROW LEVEL SECURITY; ALTER TABLE mastery_states FORCE ROW LEVEL SECURITY;
ALTER TABLE mastery_events ENABLE ROW LEVEL SECURITY; ALTER TABLE mastery_events FORCE ROW LEVEL SECURITY;
ALTER TABLE error_events ENABLE ROW LEVEL SECURITY; ALTER TABLE error_events FORCE ROW LEVEL SECURITY;
CREATE POLICY attempts_learner_select ON attempts FOR SELECT USING(learner_id=app_current_learner_id());
CREATE POLICY responses_learner_select ON responses FOR SELECT USING(EXISTS(SELECT 1 FROM attempts a WHERE a.id=responses.attempt_id AND a.learner_id=app_current_learner_id()));
CREATE POLICY mastery_states_learner_select ON mastery_states FOR SELECT USING(learner_id=app_current_learner_id());
CREATE POLICY mastery_events_learner_select ON mastery_events FOR SELECT USING(learner_id=app_current_learner_id());
CREATE POLICY error_events_learner_select ON error_events FOR SELECT USING(EXISTS(SELECT 1 FROM attempts a WHERE a.id=error_events.response_id AND a.workspace_id=error_events.workspace_id AND a.learner_id=app_current_learner_id()));
