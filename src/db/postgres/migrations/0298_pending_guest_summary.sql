-- Extend only the signed-in account's already-held guest summaries.
ALTER FUNCTION pending_guest_previews_v1() RENAME TO pending_guest_previews_before_summary_v1;
CREATE FUNCTION pending_guest_previews_v1() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE entries jsonb; uid uuid:=app_current_user_id();
BEGIN
 IF uid IS NULL THEN RAISE EXCEPTION 'authentication_required'; END IF;
 PERFORM assert_user_access_v1(uid);
 entries:=pending_guest_previews_before_summary_v1();
 RETURN coalesce((SELECT jsonb_agg(e.value||jsonb_build_object(
  'attemptCount',(SELECT count(*) FROM attempts a WHERE a.learner_id=h.guest_learner_id),
  'sharedMembershipCount',(SELECT count(*) FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.learner_id=h.guest_learner_id AND w.created_by_learner_id<>h.guest_learner_id AND w.deleted_at IS NULL),
  'bonusEnergy',coalesce((SELECT a.bonus FROM energy_accounts a WHERE a.learner_id=h.guest_learner_id AND a.user_id IS NULL),0),
  'energyMerged',h.energy_merged_at IS NOT NULL) ORDER BY e.ordinality)
 FROM jsonb_array_elements(entries) WITH ORDINALITY e(value,ordinality)
 JOIN pending_guest_saves h ON h.guest_learner_id=(e.value->>'guestId')::uuid AND h.user_id=uid),'[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION pending_guest_previews_v1() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'pending_guest_previews_before_summary_v1()','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION pending_guest_previews_v1() TO %I',r.rolname);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION pending_guest_previews_before_summary_v1() FROM %I',r.rolname);
 END LOOP;
END $$;
