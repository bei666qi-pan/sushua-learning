-- 0168 corrected fallback attempt accounting. Resume only material batches that
-- were terminally blocked by the old counter; immutable job/reservation history
-- remains in learning_batch_jobs and continues to enforce cost and token caps.
WITH recoverable AS (
 SELECT b.preparation_id,b.ordinal
 FROM learning_batches b
 JOIN learning_preparations p ON p.id=b.preparation_id
 JOIN jobs j ON j.id=b.job_id
 WHERE p.plan_snapshot IS NOT NULL
   AND b.state IN ('paused','failed')
   AND j.error_code='budget_exceeded'
   AND b.retry<2
)
UPDATE learning_batches b
SET state='waiting',retry=retry+1,job_id=NULL,error_code=NULL,
    generation_id=NULL,generated_result=NULL
FROM recoverable r
WHERE b.preparation_id=r.preparation_id AND b.ordinal=r.ordinal;

-- Keep the preparation terminal here. The normal retry endpoint will acquire a
-- user-capacity slot before returning it to running, so this migration cannot
-- bypass the same admission control used by a real upload.
