-- A historical rating cannot be attached to content that did not exist yet.
-- Existing logs are immutable; this guard applies to new insertions only.
CREATE FUNCTION guard_review_version_time_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM flashcard_versions v
    WHERE v.id=NEW.flashcard_version_id AND v.workspace_id=NEW.workspace_id
      AND v.flashcard_id=NEW.flashcard_id AND v.created_at<=NEW.reviewed_at
  ) THEN
    RAISE EXCEPTION 'invalid_review_time';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_review_version_time_v1() FROM PUBLIC;
CREATE TRIGGER review_version_time_guard BEFORE INSERT ON review_logs
  FOR EACH ROW EXECUTE FUNCTION guard_review_version_time_v1();
