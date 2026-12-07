-- Keep old imports and recovered jobs from resurrecting a permanently erased ID.
CREATE FUNCTION prevent_erased_workspace_recreation_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL) THEN
  IF EXISTS(SELECT 1 FROM learning_data_erased_courses WHERE workspace_id=NEW.id) THEN
   RAISE EXCEPTION 'workspace_deleted';
  END IF;
 END IF;
 RETURN NEW;
END
$$;
CREATE TRIGGER prevent_erased_workspace_recreation
 BEFORE INSERT OR UPDATE OF deleted_at ON workspaces
 FOR EACH ROW EXECUTE FUNCTION prevent_erased_workspace_recreation_v1();
