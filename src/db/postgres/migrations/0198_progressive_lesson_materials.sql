ALTER TABLE course_sessions ADD COLUMN material_version_ids uuid[] NOT NULL DEFAULT '{}';
