-- The source snapshot shares course_jobs ownership, RLS and erasure lifecycle.
-- Save a paid fetch before ingestion so retries reuse it rather than fetch again.
ALTER TABLE course_jobs ADD COLUMN source_snapshot jsonb;
