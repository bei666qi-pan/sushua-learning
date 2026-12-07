-- Pinning changes presentation order only; the source and its learning data stay intact.
ALTER TABLE course_sessions ADD COLUMN lesson_pinned_at timestamptz;
ALTER TABLE course_link_episodes ADD COLUMN lesson_pinned_at timestamptz;
