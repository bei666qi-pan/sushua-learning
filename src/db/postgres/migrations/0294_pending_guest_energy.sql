-- Energy is transferred only by the final, explicitly confirmed merge stage.
ALTER TABLE pending_guest_saves ADD COLUMN energy_merged_at timestamptz,ADD COLUMN energy_target_learner_id uuid REFERENCES learners(id) ON DELETE RESTRICT;
ALTER TABLE pending_guest_saves ADD CONSTRAINT pending_guest_energy_pair CHECK((energy_merged_at IS NULL)=(energy_target_learner_id IS NULL));

ALTER FUNCTION energy_ensure_v1(uuid) RENAME TO energy_ensure_before_guest_merge_v1;
CREATE FUNCTION energy_ensure_v1(p_learner uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid;
BEGIN
 SELECT user_id INTO uid FROM learners WHERE id=p_learner;
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-owner:'||coalesce(uid,p_learner)::text,0));
 IF EXISTS(SELECT 1 FROM pending_guest_saves WHERE guest_learner_id=p_learner AND energy_merged_at IS NOT NULL)
 THEN RAISE EXCEPTION 'guest_energy_transferred'; END IF;
 RETURN energy_ensure_before_guest_merge_v1(p_learner);
END $$;

CREATE FUNCTION merge_pending_guest_energy_v1(p_guest uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid:=app_current_user_id(); actor uuid:=app_current_learner_id(); held pending_guest_saves%ROWTYPE;
 source_account energy_accounts%ROWTYPE; target_id uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 IF uid IS NULL OR actor IS NULL OR p_guest IS NULL OR actor=p_guest OR NOT EXISTS(SELECT 1 FROM learners WHERE id=actor AND user_id=uid)
 THEN RAISE EXCEPTION 'authentication_required'; END IF;
 PERFORM assert_user_access_v1(uid);
 SELECT * INTO held FROM pending_guest_saves WHERE guest_learner_id=p_guest FOR UPDATE;
 IF NOT FOUND OR held.user_id<>uid THEN RAISE EXCEPTION 'guest_save_not_found'; END IF;
 IF held.energy_merged_at IS NOT NULL THEN
  IF held.energy_target_learner_id<>actor THEN RAISE EXCEPTION 'guest_save_conflict'; END IF;
  RETURN 'already_merged';
 END IF;
 -- Never consume the energy until all guest courses and memberships have moved.
 IF EXISTS(SELECT 1 FROM workspaces WHERE created_by_learner_id=p_guest AND deleted_at IS NULL)
  OR EXISTS(SELECT 1 FROM workspace_members WHERE learner_id=p_guest)
 THEN RAISE EXCEPTION 'guest_merge_incomplete'; END IF;
 IF EXISTS(SELECT 1 FROM jobs WHERE learner_id=p_guest AND state IN ('queued','running','cancel_requested'))
  OR EXISTS(SELECT 1 FROM course_jobs WHERE learner_id=p_guest AND state IN ('queued','running'))
  OR EXISTS(SELECT 1 FROM course_work_items WHERE learner_id=p_guest AND state IN ('queued','running'))
  OR EXISTS(SELECT 1 FROM learning_preparations WHERE learner_id=p_guest AND state IN ('waiting','running'))
  OR EXISTS(SELECT 1 FROM learning_data_operations WHERE learner_id=p_guest AND state IN ('queued','running','failed'))
  OR EXISTS(SELECT 1 FROM energy_live_receipts WHERE learner_id=p_guest AND state='running')
  OR EXISTS(SELECT 1 FROM ai_budget_reservations WHERE learner_id=p_guest AND state IN ('reserved','unknown'))
  OR EXISTS(SELECT 1 FROM library_embedding_paid WHERE learner_id=p_guest AND state IN ('reserved','unknown'))
 THEN RAISE EXCEPTION 'guest_work_pending'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('energy-owner:'||p_guest::text,0));
 target_id:=energy_ensure_v1(actor);
 PERFORM 1 FROM energy_accounts WHERE id=target_id FOR UPDATE;
 SELECT * INTO source_account FROM energy_accounts WHERE learner_id=p_guest AND user_id IS NULL FOR UPDATE;
 IF FOUND THEN
  IF EXISTS(SELECT 1 FROM energy_requests WHERE account_id=source_account.id AND state='held')
   OR EXISTS(SELECT 1 FROM energy_requests r JOIN energy_chat_receipts c ON c.request_id=r.id WHERE r.account_id=source_account.id AND NOT c.completed)
   OR EXISTS(SELECT 1 FROM energy_requests r JOIN energy_direct_receipts c ON c.request_id=r.id WHERE r.account_id=source_account.id AND c.state='running')
  THEN RAISE EXCEPTION 'guest_work_pending'; END IF;
  IF EXISTS(SELECT 1 FROM energy_requests a JOIN energy_requests b ON b.account_id=target_id AND b.request_key=a.request_key WHERE a.account_id=source_account.id)
  THEN RAISE EXCEPTION 'energy_request_conflict'; END IF;
  -- Historical work links must already point to transferred resources.
  IF EXISTS(SELECT 1 FROM energy_work_links l JOIN energy_requests r ON r.id=l.request_id WHERE l.learner_id=p_guest AND r.account_id=source_account.id AND (
   l.source NOT IN ('job','course','work') OR
   l.source='job' AND EXISTS(SELECT 1 FROM jobs j WHERE j.id=l.resource_id AND j.learner_id IS DISTINCT FROM actor) OR
   l.source='course' AND EXISTS(SELECT 1 FROM course_jobs j WHERE j.id=l.resource_id AND j.learner_id IS DISTINCT FROM actor) OR
   l.source='work' AND EXISTS(SELECT 1 FROM course_work_items j WHERE j.id=l.resource_id AND j.learner_id IS DISTINCT FROM actor)
  )) THEN RAISE EXCEPTION 'guest_merge_incomplete'; END IF;
  UPDATE energy_work_links SET learner_id=actor WHERE learner_id=p_guest AND request_id IN(SELECT id FROM energy_requests WHERE account_id=source_account.id);
  UPDATE energy_requests SET account_id=target_id WHERE account_id=source_account.id;
  UPDATE energy_ledger SET account_id=target_id,event_key='merged:'||source_account.id::text||':'||event_key WHERE account_id=source_account.id;
  -- Daily allowance is not duplicated; earned bonus follows the guest exactly once.
  UPDATE energy_accounts SET bonus=bonus+source_account.bonus,version=version+1 WHERE id=target_id;
  UPDATE energy_accounts SET daily=0,bonus=0,version=version+1 WHERE id=source_account.id;
 END IF;
 UPDATE pending_guest_saves SET energy_merged_at=now(),energy_target_learner_id=actor WHERE guest_learner_id=p_guest;
 RETURN 'merged';
END $$;
REVOKE ALL ON FUNCTION energy_ensure_v1(uuid),merge_pending_guest_energy_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_ensure_before_guest_merge_v1(uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_ensure_v1(uuid) TO %I',r.rolname);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION energy_ensure_before_guest_merge_v1(uuid) FROM %I',r.rolname);
 END LOOP;
END $$;
