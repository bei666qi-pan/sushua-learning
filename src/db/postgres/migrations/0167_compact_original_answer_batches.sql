-- Earlier workers deliberately stored one unanswered original per durable job.
-- The model/output contracts now support bounded batches of eight and isolate
-- malformed multi-item output by bisecting it. Compact only untouched singleton
-- rows; completed, failed, partial, or in-flight work keeps its audit boundary.
WITH singleton AS (
 SELECT b.preparation_id,b.ordinal,b.original_version_ids[1] AS version_id,
        row_number() OVER (PARTITION BY b.preparation_id ORDER BY b.ordinal) AS position
 FROM learning_batches b
 JOIN learning_preparations p ON p.id=b.preparation_id
 WHERE p.plan_snapshot IS NULL
   AND b.state='waiting' AND b.job_id IS NULL
   AND cardinality(b.original_version_ids)=1
), grouped AS (
 SELECT preparation_id,((position-1)/8)::integer AS group_number,
        min(ordinal) AS keeper_ordinal,
        array_agg(ordinal ORDER BY ordinal) AS ordinals,
        array_agg(version_id ORDER BY ordinal) AS version_ids
 FROM singleton
 GROUP BY preparation_id,((position-1)/8)::integer
 HAVING count(*)>1
), removed AS (
 DELETE FROM learning_batches b
 USING grouped g
 WHERE b.preparation_id=g.preparation_id
   AND b.ordinal=ANY(g.ordinals)
   AND b.ordinal<>g.keeper_ordinal
 RETURNING b.preparation_id,b.ordinal
)
UPDATE learning_batches keeper
SET original_version_ids=g.version_ids,
    requested_count=cardinality(g.version_ids),
    title='原题答案（批量）'
FROM grouped g
WHERE keeper.preparation_id=g.preparation_id
  AND keeper.ordinal=g.keeper_ordinal
  AND (SELECT count(*) FROM removed)>=0;
