CREATE OR REPLACE FUNCTION guard_continuity_preferences_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM learning_data_operations o WHERE o.learner_id=NEW.learner_id AND o.kind='delete' AND o.scope='all' AND o.state IN ('queued','running','failed')) THEN RAISE EXCEPTION 'learning_data_deletion_pending';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_continuity_preferences_v1() FROM PUBLIC;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='learning_preferences'::regclass AND tgname='preferences_data_fence' AND NOT tgisinternal) THEN
  CREATE TRIGGER preferences_data_fence BEFORE INSERT OR UPDATE ON learning_preferences FOR EACH ROW EXECUTE FUNCTION guard_continuity_preferences_v1();
 END IF;
END $$;
