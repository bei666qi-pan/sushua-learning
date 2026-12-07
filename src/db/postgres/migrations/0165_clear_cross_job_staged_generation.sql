-- A refill is a new durable job. Staged model output is receipt-bound to the
-- job that paid for it and cannot be replayed after learning_batches.job_id is
-- replaced. Keep the immutable audit and published questions, but clear the
-- unusable staging pointer so the new job opens its own audit.
UPDATE learning_batches AS batch
SET generation_id = NULL,
    generated_result = NULL
WHERE batch.state IN ('waiting','running','failed','partial','paused')
  AND batch.generation_id IS NOT NULL
  AND (
    batch.job_id IS NULL
    OR EXISTS (
      SELECT 1
      FROM ai_generations AS generation
      WHERE generation.id = batch.generation_id
        AND generation.job_id IS DISTINCT FROM batch.job_id
    )
  );
