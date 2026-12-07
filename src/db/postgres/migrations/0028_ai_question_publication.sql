ALTER TABLE question_versions
  ADD CONSTRAINT question_versions_ai_generation_fk
  FOREIGN KEY (workspace_id, ai_generation_id)
  REFERENCES ai_generations(workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT question_versions_ai_generation_metadata
  CHECK (ai_generation_id IS NULL OR (generator_model IS NOT NULL AND prompt_version IS NOT NULL));
