-- A proved guest can be kept for a signed-in account while the user decides.
-- This records no ownership transfer and stores no bearer credential.
CREATE TABLE pending_guest_saves (
 guest_learner_id uuid PRIMARY KEY REFERENCES learners(id) ON DELETE RESTRICT,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pending_guest_saves ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_guest_saves FORCE ROW LEVEL SECURITY;
REVOKE ALL ON pending_guest_saves FROM PUBLIC;

CREATE FUNCTION hold_guest_for_account_v1(p_guest uuid,p_token_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid:=app_current_user_id(); g guest_sessions%ROWTYPE; l learners%ROWTYPE; owner uuid;
BEGIN
 IF uid IS NULL OR p_guest IS NULL OR p_token_hash IS NULL THEN RAISE EXCEPTION 'authentication_required'; END IF;
 PERFORM assert_user_access_v1(uid);
 SELECT * INTO l FROM learners WHERE id=p_guest FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'invalid_guest_proof'; END IF;
 SELECT * INTO g FROM guest_sessions WHERE learner_id=p_guest AND token_hash=p_token_hash FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'invalid_guest_proof'; END IF;
 SELECT user_id INTO owner FROM pending_guest_saves WHERE guest_learner_id=p_guest;
 IF owner IS NOT NULL THEN
  IF owner<>uid THEN RAISE EXCEPTION 'guest_save_conflict'; END IF;
  RETURN 'already_held';
 END IF;
 IF g.expires_at<=now() OR g.claimed_at IS NOT NULL OR g.claimed_by_user_id IS NOT NULL OR l.user_id IS NOT NULL
 THEN RAISE EXCEPTION 'invalid_guest_proof'; END IF;
 INSERT INTO pending_guest_saves(guest_learner_id,user_id) VALUES(p_guest,uid);
 RETURN 'held';
END $$;
REVOKE ALL ON FUNCTION hold_guest_for_account_v1(uuid,text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_guest_learner(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION hold_guest_for_account_v1(uuid,text) TO %I',r.rolname);
 END LOOP;
END $$;

-- The existing cleanup retains its normal policy for all other guests.
CREATE OR REPLACE FUNCTION purge_expired_guest_learners(p_before timestamptz,p_limit integer)
RETURNS TABLE(purged_sessions integer,purged_learners integer,purged_workspaces integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ids uuid[]:=ARRAY[]::uuid[];
BEGIN
 IF p_before IS NULL OR p_before>now() THEN RAISE EXCEPTION 'invalid_guest_cleanup_cutoff' USING ERRCODE='P0001'; END IF;
 IF p_limit IS NULL OR p_limit<1 OR p_limit>1000 THEN RAISE EXCEPTION 'invalid_guest_cleanup_limit' USING ERRCODE='P0001'; END IF;
 SELECT coalesce(array_agg(c.learner_id ORDER BY c.expires_at,c.session_id),ARRAY[]::uuid[]) INTO ids FROM (
  SELECT gs.learner_id,gs.expires_at,gs.id AS session_id FROM guest_sessions gs JOIN learners l ON l.id=gs.learner_id
  WHERE gs.expires_at<=p_before AND gs.claimed_at IS NULL AND gs.claimed_by_user_id IS NULL AND l.user_id IS NULL
   AND NOT EXISTS(SELECT 1 FROM pending_guest_saves h WHERE h.guest_learner_id=l.id)
   AND NOT EXISTS(SELECT 1 FROM workspace_members wm JOIN workspaces w ON w.id=wm.workspace_id
    WHERE wm.learner_id=l.id AND wm.role='owner' AND w.created_by_learner_id<>l.id)
  ORDER BY gs.expires_at,gs.id FOR UPDATE OF gs,l SKIP LOCKED LIMIT p_limit
 ) c;
 purged_sessions:=cardinality(ids);
 IF purged_sessions=0 THEN purged_learners:=0;purged_workspaces:=0;RETURN NEXT;RETURN;END IF;
 SELECT count(*)::integer INTO purged_workspaces FROM workspaces WHERE created_by_learner_id=ANY(ids);
 DELETE FROM workspaces WHERE created_by_learner_id=ANY(ids);
 DELETE FROM learners l WHERE l.id=ANY(ids) AND l.user_id IS NULL
  AND NOT EXISTS(SELECT 1 FROM pending_guest_saves h WHERE h.guest_learner_id=l.id)
  AND EXISTS(SELECT 1 FROM guest_sessions gs WHERE gs.learner_id=l.id AND gs.expires_at<=p_before AND gs.claimed_at IS NULL AND gs.claimed_by_user_id IS NULL);
 GET DIAGNOSTICS purged_learners=ROW_COUNT;
 IF purged_learners<>purged_sessions THEN RAISE EXCEPTION 'guest_cleanup_concurrent_state_changed' USING ERRCODE='P0001'; END IF;
 RETURN NEXT;
END $$;

-- A held guest cannot be transferred to a different account through older claim paths.
CREATE FUNCTION guard_pending_guest_owner_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE guest uuid; claimant uuid; held_by uuid;
BEGIN
 IF TG_TABLE_NAME='learners' THEN guest:=NEW.id;claimant:=NEW.user_id;
 ELSIF TG_TABLE_NAME='guest_sessions' THEN guest:=NEW.learner_id;claimant:=NEW.claimed_by_user_id;
 ELSE guest:=NEW.guest_learner_id;claimant:=NEW.user_id; END IF;
 IF claimant IS NULL THEN RETURN NEW; END IF;
 SELECT user_id INTO held_by FROM pending_guest_saves WHERE guest_learner_id=guest;
 IF held_by IS NOT NULL AND held_by<>claimant THEN RAISE EXCEPTION 'guest_save_conflict'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_pending_guest_owner_v1() FROM PUBLIC;
CREATE TRIGGER pending_guest_learner_owner BEFORE UPDATE OF user_id ON learners FOR EACH ROW EXECUTE FUNCTION guard_pending_guest_owner_v1();
CREATE TRIGGER pending_guest_session_owner BEFORE UPDATE OF claimed_by_user_id ON guest_sessions FOR EACH ROW EXECUTE FUNCTION guard_pending_guest_owner_v1();
CREATE TRIGGER pending_guest_annotation_owner BEFORE INSERT ON annotation_claims FOR EACH ROW EXECUTE FUNCTION guard_pending_guest_owner_v1();

-- A signed-in account can recover its own pending summaries after the guest cookie expires.
CREATE FUNCTION pending_guest_previews_v1() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid:=app_current_user_id(); result jsonb;
BEGIN
 IF uid IS NULL THEN RAISE EXCEPTION 'authentication_required'; END IF;
 PERFORM assert_user_access_v1(uid);
 SELECT coalesce(jsonb_agg(entry ORDER BY held_at DESC,guest_id DESC),'[]'::jsonb) INTO result FROM (
  SELECT h.created_at AS held_at,h.guest_learner_id AS guest_id,
   jsonb_build_object('guestId',h.guest_learner_id,'heldAt',h.created_at,
    'courseCount',(SELECT count(*) FROM workspaces w WHERE w.created_by_learner_id=h.guest_learner_id AND w.deleted_at IS NULL AND NOT w.classroom_storage),
    'courses',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'title',c.title) ORDER BY c.created_at DESC,c.id DESC)
     FROM (SELECT id,title,created_at FROM workspaces WHERE created_by_learner_id=h.guest_learner_id AND deleted_at IS NULL AND NOT classroom_storage ORDER BY created_at DESC,id DESC LIMIT 100) c),'[]'::jsonb),
    'annotationCount',(SELECT count(*) FROM annotation_documents a WHERE a.learner_id=h.guest_learner_id)) AS entry
  FROM pending_guest_saves h WHERE h.user_id=uid ORDER BY h.created_at DESC,h.guest_learner_id DESC LIMIT 101
 ) previews;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION pending_guest_previews_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_guest_learner(text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION pending_guest_previews_v1() TO %I',r.rolname);
 END LOOP;
END $$;
