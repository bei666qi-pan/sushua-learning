-- Complete a new account on the proved guest learner before any new learner is resolved.
ALTER TABLE users ADD COLUMN energy_guest_id uuid REFERENCES learners(id) ON DELETE SET NULL,ADD COLUMN energy_guest_proof text;
CREATE OR REPLACE FUNCTION energy_auth_account_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE u users%ROWTYPE;g guest_sessions%ROWTYPE;BEGIN
 SELECT * INTO u FROM users WHERE id=NEW.user_id;
 IF u.energy_guest_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM learners WHERE user_id=u.id) THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('energy-signup-guest:'||u.energy_guest_id::text,0));
  SELECT * INTO g FROM guest_sessions WHERE learner_id=u.energy_guest_id AND token_hash=u.energy_guest_proof AND expires_at>now() AND claimed_at IS NULL FOR UPDATE;
  IF FOUND AND EXISTS(SELECT 1 FROM learners WHERE id=g.learner_id AND user_id IS NULL) THEN
   UPDATE learners SET user_id=u.id WHERE id=g.learner_id AND user_id IS NULL;
   UPDATE guest_sessions SET claimed_at=now(),claimed_by_user_id=u.id,last_seen_at=now() WHERE id=g.id;
   PERFORM energy_ensure_v1(g.learner_id);
  END IF;
 END IF;
 PERFORM energy_register_v1(NEW.user_id,u.energy_inviter_id);
 UPDATE users SET energy_guest_id=NULL,energy_guest_proof=NULL WHERE id=u.id AND energy_guest_id IS NOT NULL;
 RETURN NEW;
END $$;
