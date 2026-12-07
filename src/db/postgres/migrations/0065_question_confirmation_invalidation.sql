-- A confirmation attests to one immutable version, never to later edits.
CREATE FUNCTION invalidate_question_confirmation_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.current_version_id IS NOT NULL
    AND NEW.current_version_id IS DISTINCT FROM OLD.current_version_id
    AND NEW.status='ready' THEN
    NEW.status:='draft';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER question_confirmation_version_changed
BEFORE UPDATE OF current_version_id ON questions
FOR EACH ROW EXECUTE FUNCTION invalidate_question_confirmation_v1();
REVOKE ALL ON FUNCTION invalidate_question_confirmation_v1() FROM PUBLIC;
