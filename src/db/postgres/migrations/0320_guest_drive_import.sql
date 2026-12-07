-- Drive imports use the same verified guest identity as ordinary file imports.
-- Registered ownership and live, unclaimed guest ownership are both explicit.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['drive_connections','drive_login_sessions','drive_share_snapshots','drive_import_files'] LOOP
  EXECUTE format('ALTER POLICY drive_owner ON %I USING (
   learner_id=app_current_learner_id() AND EXISTS (
    SELECT 1 FROM learners l WHERE l.id=learner_id AND (
     l.user_id=app_current_user_id() OR (
      l.user_id IS NULL AND app_current_user_id() IS NULL AND EXISTS (
       SELECT 1 FROM guest_sessions g WHERE g.learner_id=l.id AND g.claimed_at IS NULL AND g.expires_at>now()
      )
     )
    )
   )
  ) WITH CHECK (
   learner_id=app_current_learner_id() AND EXISTS (
    SELECT 1 FROM learners l WHERE l.id=learner_id AND (
     l.user_id=app_current_user_id() OR (
      l.user_id IS NULL AND app_current_user_id() IS NULL AND EXISTS (
       SELECT 1 FROM guest_sessions g WHERE g.learner_id=l.id AND g.claimed_at IS NULL AND g.expires_at>now()
      )
     )
    )
   )
  )',t);
 END LOOP;
END $$;
