ALTER TABLE course_artifacts ADD COLUMN creation_key text CHECK(length(creation_key) BETWEEN 1 AND 200);
CREATE UNIQUE INDEX course_artifact_creation_key ON course_artifacts(workspace_id,learner_id,creation_key) WHERE creation_key IS NOT NULL;
