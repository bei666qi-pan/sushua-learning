-- No application write policies: audited mutation functions are introduced separately.
CREATE TABLE flashcard_decks (
  id uuid PRIMARY KEY CHECK(substring(id::text FROM 15 FOR 1)='7'),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  UNIQUE(workspace_id,id)
);
CREATE UNIQUE INDEX flashcard_decks_title_active ON flashcard_decks(workspace_id,title) WHERE deleted_at IS NULL;
CREATE INDEX flashcard_decks_cursor ON flashcard_decks(workspace_id,created_at,id);
CREATE TABLE flashcards (
  id uuid PRIMARY KEY CHECK(substring(id::text FROM 15 FOR 1)='7'),
  workspace_id uuid NOT NULL, deck_id uuid NOT NULL,
  type text NOT NULL CHECK(type IN ('basic','cloze','formula')),
  origin text NOT NULL CHECK(origin IN ('user','ai')),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','ready','suspended')),
  current_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,deck_id) REFERENCES flashcard_decks(workspace_id,id) ON DELETE CASCADE,
  CHECK(status<>'ready' OR current_version_id IS NOT NULL)
);
CREATE INDEX flashcards_deck_cursor ON flashcards(workspace_id,deck_id,created_at,id);
CREATE TABLE flashcard_versions (
  id uuid PRIMARY KEY CHECK(substring(id::text FROM 15 FOR 1)='7'),
  workspace_id uuid NOT NULL, flashcard_id uuid NOT NULL,
  version integer NOT NULL CHECK(version>0),
  front text NOT NULL CHECK(length(btrim(front)) BETWEEN 1 AND 20000),
  back text NOT NULL CHECK(length(btrim(back)) BETWEEN 1 AND 20000),
  cloze jsonb, formula_latex text,
  ai_generation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(flashcard_id,version), UNIQUE(workspace_id,id), UNIQUE(workspace_id,flashcard_id,id),
  FOREIGN KEY(workspace_id,flashcard_id) REFERENCES flashcards(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,ai_generation_id) REFERENCES ai_generations(workspace_id,id) ON DELETE RESTRICT
);
CREATE INDEX flashcard_versions_generation ON flashcard_versions(workspace_id,ai_generation_id);
ALTER TABLE flashcards ADD CONSTRAINT flashcards_current_version_fk
  FOREIGN KEY(workspace_id,id,current_version_id) REFERENCES flashcard_versions(workspace_id,flashcard_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX flashcards_current_version ON flashcards(workspace_id,id,current_version_id);
CREATE TABLE flashcard_sources (
  workspace_id uuid NOT NULL, flashcard_version_id uuid NOT NULL,
  document_version_id uuid NOT NULL, block_id uuid NOT NULL,
  source_quote text NOT NULL CHECK(length(btrim(source_quote)) BETWEEN 1 AND 20000),
  source_hash text NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY(flashcard_version_id,block_id,source_hash),
  FOREIGN KEY(workspace_id,flashcard_version_id) REFERENCES flashcard_versions(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,document_version_id,block_id) REFERENCES blocks(workspace_id,document_version_id,id) ON DELETE RESTRICT
);
CREATE INDEX flashcard_sources_block ON flashcard_sources(workspace_id,document_version_id,block_id);

CREATE TABLE review_states (
  workspace_id uuid NOT NULL, learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  flashcard_id uuid NOT NULL, revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
  due timestamptz NOT NULL, last_review timestamptz,
  stability double precision NOT NULL DEFAULT 0 CHECK(stability>=0 AND stability<=36500),
  difficulty double precision NOT NULL DEFAULT 0 CHECK(difficulty>=0 AND difficulty<=10),
  elapsed_days integer NOT NULL DEFAULT 0 CHECK(elapsed_days>=0),
  scheduled_days integer NOT NULL DEFAULT 0 CHECK(scheduled_days>=0),
  learning_steps integer NOT NULL DEFAULT 0 CHECK(learning_steps>=0),
  reps integer NOT NULL DEFAULT 0 CHECK(reps>=0), lapses integer NOT NULL DEFAULT 0 CHECK(lapses>=0 AND lapses<=reps),
  state smallint NOT NULL DEFAULT 0 CHECK(state BETWEEN 0 AND 3),
  fsrs_version text NOT NULL, parameters_hash text NOT NULL CHECK(parameters_hash ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY(learner_id,flashcard_id),
  FOREIGN KEY(workspace_id,flashcard_id) REFERENCES flashcards(workspace_id,id) ON DELETE CASCADE,
  CHECK((reps=0 AND state=0 AND stability=0 AND difficulty=0 AND last_review IS NULL)
    OR (reps>0 AND state<>0 AND stability>0 AND difficulty>=1 AND last_review IS NOT NULL AND due>last_review))
);
CREATE INDEX review_states_due ON review_states(learner_id,due,flashcard_id);
CREATE INDEX review_states_card ON review_states(workspace_id,flashcard_id);
CREATE TABLE review_logs (
  id uuid PRIMARY KEY CHECK(substring(id::text FROM 15 FOR 1)='7'),
  workspace_id uuid NOT NULL, learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  flashcard_id uuid NOT NULL, flashcard_version_id uuid NOT NULL,
  client_key text NOT NULL CHECK(length(client_key) BETWEEN 1 AND 200),
  rating smallint NOT NULL CHECK(rating BETWEEN 1 AND 4), reviewed_at timestamptz NOT NULL,
  fsrs_version text NOT NULL, parameters_hash text NOT NULL CHECK(parameters_hash ~ '^[a-f0-9]{64}$'),
  parameters jsonb NOT NULL CHECK(jsonb_typeof(parameters)='object'),
  before_state jsonb NOT NULL CHECK(jsonb_typeof(before_state)='object'),
  after_state jsonb NOT NULL CHECK(jsonb_typeof(after_state)='object'),
  scheduler_log jsonb NOT NULL CHECK(jsonb_typeof(scheduler_log)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(learner_id,client_key),
  FOREIGN KEY(workspace_id,flashcard_id,flashcard_version_id) REFERENCES flashcard_versions(workspace_id,flashcard_id,id) ON DELETE CASCADE
);
CREATE INDEX review_logs_learner_cursor ON review_logs(learner_id,reviewed_at,id);
CREATE INDEX review_logs_card_cursor ON review_logs(workspace_id,flashcard_id,learner_id,reviewed_at,id);
CREATE INDEX review_logs_version ON review_logs(workspace_id,flashcard_id,flashcard_version_id);

CREATE FUNCTION reject_flashcard_history_update() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'flashcard_history_immutable'; END;
$$;
CREATE TRIGGER flashcard_versions_immutable BEFORE UPDATE ON flashcard_versions
  FOR EACH ROW EXECUTE FUNCTION reject_flashcard_history_update();
CREATE TRIGGER flashcard_sources_immutable BEFORE UPDATE ON flashcard_sources
  FOR EACH ROW EXECUTE FUNCTION reject_flashcard_history_update();
CREATE TRIGGER review_logs_immutable BEFORE UPDATE ON review_logs
  FOR EACH ROW EXECUTE FUNCTION reject_flashcard_history_update();

ALTER TABLE flashcard_decks ENABLE ROW LEVEL SECURITY; ALTER TABLE flashcard_decks FORCE ROW LEVEL SECURITY;
ALTER TABLE flashcards ENABLE ROW LEVEL SECURITY; ALTER TABLE flashcards FORCE ROW LEVEL SECURITY;
ALTER TABLE flashcard_versions ENABLE ROW LEVEL SECURITY; ALTER TABLE flashcard_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE flashcard_sources ENABLE ROW LEVEL SECURITY; ALTER TABLE flashcard_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE review_states ENABLE ROW LEVEL SECURITY; ALTER TABLE review_states FORCE ROW LEVEL SECURITY;
ALTER TABLE review_logs ENABLE ROW LEVEL SECURITY; ALTER TABLE review_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY flashcard_decks_visible ON flashcard_decks FOR SELECT USING(
  deleted_at IS NULL AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.deleted_at IS NULL));
CREATE POLICY flashcards_visible ON flashcards FOR SELECT USING(
  deleted_at IS NULL AND EXISTS(SELECT 1 FROM flashcard_decks d WHERE d.id=deck_id AND d.workspace_id=flashcards.workspace_id));
CREATE POLICY flashcard_versions_visible ON flashcard_versions FOR SELECT USING(
  EXISTS(SELECT 1 FROM flashcards c WHERE c.id=flashcard_id AND c.workspace_id=flashcard_versions.workspace_id));
CREATE POLICY flashcard_sources_visible ON flashcard_sources FOR SELECT USING(
  EXISTS(SELECT 1 FROM flashcard_versions v WHERE v.id=flashcard_version_id AND v.workspace_id=flashcard_sources.workspace_id));
CREATE POLICY review_states_private ON review_states FOR SELECT USING(
  learner_id=app_current_learner_id() AND app_learning_workspace_active(workspace_id));
CREATE POLICY review_logs_private ON review_logs FOR SELECT USING(
  learner_id=app_current_learner_id() AND app_learning_workspace_active(workspace_id));
