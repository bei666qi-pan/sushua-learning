-- Archiving is an organizational state; it never changes processing or learning records.
ALTER TABLE course_sessions ADD COLUMN lesson_archived_at timestamptz;
ALTER TABLE course_link_episodes ADD COLUMN lesson_archived_at timestamptz;
