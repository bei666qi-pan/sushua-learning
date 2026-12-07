ALTER TYPE job_type ADD VALUE IF NOT EXISTS 'question.generate';

CREATE TYPE ai_generation_status AS ENUM ('queued', 'running', 'succeeded', 'failed', 'cancelled');
CREATE TYPE ai_cache_scope AS ENUM ('private', 'public');
CREATE TYPE budget_scope AS ENUM ('site', 'workspace', 'learner', 'task');

ALTER TABLE jobs ADD CONSTRAINT jobs_workspace_id_unique UNIQUE (workspace_id, id);

CREATE TABLE ai_generations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  task_type job_type NOT NULL,
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 120),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 240),
  prompt_version text NOT NULL CHECK (length(prompt_version) BETWEEN 1 AND 120),
  input_hash char(64) NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 4096),
  status ai_generation_status NOT NULL DEFAULT 'queued',
  schema_valid boolean,
  grounded boolean,
  input_tokens integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  cached_tokens integer CHECK (cached_tokens IS NULL OR cached_tokens >= 0),
  output_tokens integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  cost numeric(14,6) CHECK (cost IS NULL OR cost >= 0),
  currency char(3) NOT NULL DEFAULT 'CNY' CHECK (currency ~ '^[A-Z]{3}$'),
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  provider_request_id text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT ai_generations_id_uuidv7 CHECK (substring(id::text FROM 15 FOR 1) = '7'),
  CONSTRAINT ai_generations_workspace_id_unique UNIQUE (workspace_id, id),
  CONSTRAINT ai_generations_job_fk FOREIGN KEY (workspace_id, job_id) REFERENCES jobs(workspace_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX ai_generations_provider_request_unique ON ai_generations(provider, provider_request_id) WHERE provider_request_id IS NOT NULL;
CREATE INDEX ai_generations_workspace_created_idx ON ai_generations(workspace_id, created_at, id);
CREATE INDEX ai_generations_job_idx ON ai_generations(workspace_id, job_id);

CREATE TABLE ai_cache (
  cache_key char(64) PRIMARY KEY CHECK (cache_key ~ '^[0-9a-f]{64}$'),
  scope ai_cache_scope NOT NULL DEFAULT 'private',
  workspace_id uuid,
  document_version_id uuid,
  source_hash char(64),
  question_version_id uuid,
  task_type job_type NOT NULL,
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 240),
  prompt_version text NOT NULL CHECK (length(prompt_version) BETWEEN 1 AND 120),
  settings_hash char(64) NOT NULL CHECK (settings_hash ~ '^[0-9a-f]{64}$'),
  result_generation_id uuid,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_cache_private_workspace_required CHECK ((scope = 'private' AND workspace_id IS NOT NULL) OR (scope = 'public' AND workspace_id IS NULL)),
  CONSTRAINT ai_cache_source_hash_format CHECK (source_hash IS NULL OR source_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ai_cache_document_version_fk FOREIGN KEY (workspace_id, document_version_id) REFERENCES document_versions(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT ai_cache_question_version_fk FOREIGN KEY (workspace_id, question_version_id) REFERENCES question_versions(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT ai_cache_generation_fk FOREIGN KEY (workspace_id, result_generation_id) REFERENCES ai_generations(workspace_id, id) ON DELETE SET NULL
);
CREATE INDEX ai_cache_private_lookup_idx ON ai_cache(workspace_id, task_type, model, prompt_version, expires_at) WHERE scope = 'private';

CREATE TABLE ai_usage (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  learner_id uuid,
  generation_id uuid NOT NULL,
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 120),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 240),
  task_type job_type NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  cached_tokens integer NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  unit_rates jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(unit_rates) = 'object' AND octet_length(unit_rates::text) <= 2048),
  cost numeric(14,6) NOT NULL CHECK (cost >= 0),
  currency char(3) NOT NULL DEFAULT 'CNY' CHECK (currency ~ '^[A-Z]{3}$'),
  occurred_at timestamptz NOT NULL,
  CONSTRAINT ai_usage_id_uuidv7 CHECK (substring(id::text FROM 15 FOR 1) = '7'),
  CONSTRAINT ai_usage_generation_fk FOREIGN KEY (workspace_id, generation_id) REFERENCES ai_generations(workspace_id, id) ON DELETE RESTRICT,
  CONSTRAINT ai_usage_learner_fk FOREIGN KEY (learner_id) REFERENCES learners(id) ON DELETE SET NULL
);
CREATE INDEX ai_usage_workspace_occurred_idx ON ai_usage(workspace_id, occurred_at, id);
CREATE INDEX ai_usage_generation_idx ON ai_usage(workspace_id, generation_id);

CREATE TABLE budget_buckets (
  id uuid PRIMARY KEY,
  scope budget_scope NOT NULL,
  scope_id text NOT NULL CHECK (length(scope_id) BETWEEN 1 AND 200),
  workspace_id uuid,
  bucket_start timestamptz NOT NULL,
  reserved_cost numeric(14,6) NOT NULL DEFAULT 0 CHECK (reserved_cost >= 0),
  actual_cost numeric(14,6) NOT NULL DEFAULT 0 CHECK (actual_cost >= 0),
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  CONSTRAINT budget_buckets_id_uuidv7 CHECK (substring(id::text FROM 15 FOR 1) = '7'),
  CONSTRAINT budget_buckets_scope_workspace CHECK ((scope = 'site' AND workspace_id IS NULL) OR (scope <> 'site' AND workspace_id IS NOT NULL)),
  CONSTRAINT budget_buckets_workspace_fk FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  CONSTRAINT budget_buckets_scope_unique UNIQUE (scope, scope_id, bucket_start)
);
CREATE INDEX budget_buckets_workspace_bucket_idx ON budget_buckets(workspace_id, bucket_start) WHERE workspace_id IS NOT NULL;

ALTER TABLE ai_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_generations FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_generations_member_select ON ai_generations FOR SELECT USING (EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = ai_generations.workspace_id AND wm.learner_id = app_current_learner_id()));
CREATE POLICY ai_generations_editor_insert ON ai_generations FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = ai_generations.workspace_id AND wm.learner_id = app_current_learner_id() AND wm.role IN ('owner','editor')));

ALTER TABLE ai_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_cache FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_cache_member_select ON ai_cache FOR SELECT USING (scope = 'private' AND EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = ai_cache.workspace_id AND wm.learner_id = app_current_learner_id()));
CREATE POLICY ai_cache_editor_insert ON ai_cache FOR INSERT WITH CHECK (scope = 'private' AND EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = ai_cache.workspace_id AND wm.learner_id = app_current_learner_id() AND wm.role IN ('owner','editor')));

ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_usage_member_select ON ai_usage FOR SELECT USING (EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = ai_usage.workspace_id AND wm.learner_id = app_current_learner_id()));

ALTER TABLE budget_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_buckets FORCE ROW LEVEL SECURITY;
CREATE POLICY budget_buckets_member_select ON budget_buckets FOR SELECT USING (workspace_id IS NOT NULL AND EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = budget_buckets.workspace_id AND wm.learner_id = app_current_learner_id()));
