-- Before the structured-output schema required at least one question, a provider
-- could return {"questions":[]} and still pass transport validation. Those jobs
-- reached the downstream quality gate, where their normal one-time repair retry
-- was consumed even though no candidate had actually been produced.
--
-- Give only that exact historical signature one fresh attempt under the stricter
-- schema. This migration runs once; current empty arrays are rejected at the
-- provider boundary and therefore cannot keep resetting the retry counter.
UPDATE learning_batches AS batch
SET retry = 0,
    state = 'failed',
    error_code = 'invalid_output'
FROM jobs AS job
WHERE batch.job_id = job.id
  AND batch.retry > 0
  AND batch.state IN ('failed', 'partial', 'paused')
  AND batch.error_code = 'question_generation_validation_failed'
  AND job.error_code = 'question_generation_validation_failed'
  AND coalesce((job.checkpoint->'generationSummary'->>'acceptedCount')::integer, -1) = 0
  AND coalesce((job.checkpoint->'generationSummary'->>'missingCount')::integer, 0) > 0
  AND jsonb_typeof(job.checkpoint->'generationSummary'->'rejected') = 'array'
  AND jsonb_array_length(job.checkpoint->'generationSummary'->'rejected') = 0
  AND NOT EXISTS (
    SELECT 1
    FROM ai_generations AS generation
    JOIN question_versions AS version ON version.ai_generation_id = generation.id
    WHERE generation.job_id = job.id
  );
