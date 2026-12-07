-- Document-wide review must not silently stop at the old first 120 questions.
-- Runtime model budgets and job timeouts continue to bound paid review work.
ALTER TABLE answer_quality_requests DROP CONSTRAINT answer_quality_requests_question_version_ids_check;
ALTER TABLE answer_quality_requests ADD CONSTRAINT answer_quality_requests_question_version_ids_check CHECK(cardinality(question_version_ids)>=1);
