-- btrim(text) does not remove tabs/newlines. Guard all newly inserted versions,
-- including calls made directly through an authorized SQL function.
CREATE FUNCTION validate_flashcard_version_text_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.front !~ '[^[:space:]]' OR NEW.back !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'invalid_flashcard_request';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION validate_flashcard_version_text_v1() FROM PUBLIC;
CREATE TRIGGER flashcard_versions_nonblank BEFORE INSERT ON flashcard_versions
  FOR EACH ROW EXECUTE FUNCTION validate_flashcard_version_text_v1();
