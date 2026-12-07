-- Learners choose how densely to generate questions for a parsed document.
-- Default is a sampled practice round, not full-document coverage.
ALTER TABLE learning_preparations
  ADD COLUMN generation_intent text NOT NULL DEFAULT 'round';
ALTER TABLE learning_preparations
  ADD CONSTRAINT learning_preparations_generation_intent_check
  CHECK (generation_intent IN ('round', 'count', 'coverage'));
ALTER TABLE learning_preparations
  ADD COLUMN requested_count integer;
ALTER TABLE learning_preparations
  ADD CONSTRAINT learning_preparations_requested_count_check
  CHECK (
    (generation_intent = 'count' AND requested_count BETWEEN 1 AND 30)
    OR (generation_intent <> 'count' AND requested_count IS NULL)
  );
