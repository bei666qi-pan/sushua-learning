-- An account-held guest remains claimable after the original cookie expires.
CREATE OR REPLACE FUNCTION claim_annotation_scope_before_deferred_ownership_v1(p_guest uuid,p_token text,p_workspace uuid,p_bank_scope text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE actor uuid:=app_current_learner_id(); usr uuid:=app_current_user_id(); claim_key text;
 g guest_sessions%ROWTYPE; c annotation_claims%ROWTYPE; source annotation_documents%ROWTYPE; target annotation_documents%ROWTYPE;
 item record; column_ref record; n integer; claimed_keys jsonb:='[]'::jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 PERFORM pg_advisory_xact_lock(hashtextextended('annotation-owner:'||p_guest::text,0));
 IF actor IS NULL OR usr IS NULL OR NOT EXISTS(SELECT 1 FROM learners WHERE id=actor AND user_id=usr) THEN RAISE EXCEPTION 'authentication_required'; END IF;
 IF (p_workspace IS NULL)=(p_bank_scope IS NULL) OR p_bank_scope IS NOT NULL AND p_bank_scope NOT LIKE 'bank:%' THEN RAISE EXCEPTION 'invalid_claim_scope'; END IF;
 claim_key:=CASE WHEN p_workspace IS NOT NULL THEN 'workspace:'||p_workspace::text ELSE p_bank_scope END;
 SELECT * INTO g FROM guest_sessions WHERE learner_id=p_guest AND token_hash=p_token FOR UPDATE;
 IF NOT FOUND OR (g.expires_at<=now() AND NOT EXISTS(SELECT 1 FROM pending_guest_saves h WHERE h.guest_learner_id=p_guest AND h.user_id=usr)) OR g.claimed_by_user_id IS NOT NULL AND g.claimed_by_user_id<>usr THEN RAISE EXCEPTION 'invalid_guest_proof'; END IF;
 IF EXISTS(SELECT 1 FROM learners WHERE id=p_guest AND user_id IS NOT NULL AND user_id<>usr) THEN RAISE EXCEPTION 'invalid_guest_proof'; END IF;
 SELECT * INTO c FROM annotation_claims WHERE guest_learner_id=p_guest AND scope_key=claim_key;
 IF FOUND THEN
  IF c.target_learner_id<>actor THEN RAISE EXCEPTION 'claim_already_owned'; END IF;
  RETURN jsonb_build_object('status','already_claimed','learner_id',actor,'from_learner_id',p_guest,'workspace_id',p_workspace);
 END IF;
 IF actor=p_guest THEN RETURN jsonb_build_object('status','already_claimed','learner_id',actor,'from_learner_id',p_guest,'workspace_id',p_workspace); END IF;
 IF p_workspace IS NOT NULL THEN
  PERFORM 1 FROM workspaces WHERE id=p_workspace AND deleted_at IS NULL AND created_by_learner_id=p_guest FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'claim_not_found'; END IF;
  PERFORM 1 FROM workspace_members WHERE workspace_id=p_workspace FOR UPDATE;
  IF EXISTS(SELECT 1 FROM jobs WHERE workspace_id=p_workspace AND state IN ('queued','running','cancel_requested')) THEN RAISE EXCEPTION 'claim_work_running'; END IF;
  IF EXISTS(SELECT 1 FROM course_jobs WHERE workspace_id=p_workspace AND state IN ('queued','running')) THEN RAISE EXCEPTION 'claim_work_running'; END IF;
  PERFORM 1 FROM attempts WHERE workspace_id=p_workspace FOR UPDATE;
  IF EXISTS(SELECT 1 FROM learning_preparations WHERE workspace_id=p_workspace AND state IN ('waiting','running')) THEN RAISE EXCEPTION 'claim_work_running'; END IF;
  UPDATE workspace_members SET role='editor' WHERE workspace_id=p_workspace AND learner_id=p_guest;
  INSERT INTO workspace_members(workspace_id,learner_id,role) VALUES(p_workspace,actor,'owner') ON CONFLICT(workspace_id,learner_id) DO UPDATE SET role='owner';
  -- Transfer only learner foreign keys inside the selected workspace. Keeping
  -- both memberships until this finishes preserves composite FK integrity.
  FOR column_ref IN
   SELECT DISTINCT t.relname AS table_name,a.attname AS column_name
   FROM pg_constraint fk JOIN pg_class t ON t.oid=fk.conrelid JOIN pg_namespace ns ON ns.oid=t.relnamespace
   CROSS JOIN LATERAL unnest(fk.conkey,fk.confkey) AS k(local_col,foreign_col)
   JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.local_col
   JOIN pg_attribute b ON b.attrelid=fk.confrelid AND b.attnum=k.foreign_col
   WHERE fk.contype='f' AND ns.nspname='public' AND t.relkind='r'
    AND ((fk.confrelid='learners'::regclass AND b.attname='id') OR (fk.confrelid='workspace_members'::regclass AND b.attname='learner_id'))
    AND EXISTS(SELECT 1 FROM pg_attribute w WHERE w.attrelid=t.oid AND w.attname='workspace_id' AND NOT w.attisdropped)
    AND t.relname NOT IN ('workspace_members','annotation_documents')
   ORDER BY t.relname,a.attname
  LOOP
   EXECUTE format('UPDATE %I SET %I=$1 WHERE workspace_id=$2 AND %I=$3',column_ref.table_name,column_ref.column_name,column_ref.column_name) USING actor,p_workspace,p_guest;
  END LOOP;
  UPDATE course_artifact_versions SET learner_id=actor WHERE workspace_id=p_workspace AND learner_id=p_guest;
  UPDATE workspaces SET created_by_learner_id=actor,updated_at=now() WHERE id=p_workspace;
  DELETE FROM workspace_members WHERE workspace_id=p_workspace AND learner_id=p_guest;
 END IF;
 FOR source IN SELECT * FROM annotation_documents WHERE learner_id=p_guest AND ((p_workspace IS NOT NULL AND workspace_id=p_workspace) OR (p_bank_scope IS NOT NULL AND scope_key=p_bank_scope)) ORDER BY scope_key FOR UPDATE LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('annotation:'||actor::text||':'||source.scope_key,0));
  SELECT * INTO target FROM annotation_documents WHERE learner_id=actor AND scope_key=source.scope_key FOR UPDATE;
  IF NOT FOUND THEN
   UPDATE annotation_documents SET learner_id=actor WHERE learner_id=p_guest AND scope_key=source.scope_key;
  ELSE
   IF EXISTS(SELECT 1 FROM jsonb_each(source.document->'strokes') s JOIN jsonb_each(target.document->'strokes') t ON s.key=t.key WHERE s.value->'stroke'<>t.value->'stroke') THEN RAISE EXCEPTION 'annotation_stroke_conflict'; END IF;
   n:=target.revision;
   FOR item IN SELECT * FROM annotation_operations WHERE learner_id=p_guest AND scope_key=source.scope_key ORDER BY revision LOOP
    IF EXISTS(SELECT 1 FROM annotation_operations WHERE learner_id=actor AND scope_key=source.scope_key AND operation_id=item.operation_id AND operation<>item.operation) THEN RAISE EXCEPTION 'annotation_idempotency_conflict'; END IF;
    IF NOT EXISTS(SELECT 1 FROM annotation_operations WHERE learner_id=actor AND scope_key=source.scope_key AND operation_id=item.operation_id) THEN
     n:=n+1;INSERT INTO annotation_operations(learner_id,scope_key,operation_id,revision,operation) VALUES(actor,source.scope_key,item.operation_id,n,item.operation);
    END IF;
   END LOOP;
   -- A revision gap instructs clients to reload the merged snapshot.
   n:=n+1;
   UPDATE annotation_documents SET document=jsonb_set(jsonb_set(target.document,'{strokes}',(source.document->'strokes')||(target.document->'strokes')),'{initialized}','true'),revision=n,updated_at=now() WHERE learner_id=actor AND scope_key=source.scope_key;
   DELETE FROM annotation_documents WHERE learner_id=p_guest AND scope_key=source.scope_key;
  END IF;
  claimed_keys:=claimed_keys||jsonb_build_array(source.scope_key);
 END LOOP;
 INSERT INTO annotation_claims(guest_learner_id,scope_key,target_learner_id,user_id) VALUES(p_guest,claim_key,actor,usr);
 RETURN jsonb_build_object('status','claimed','learner_id',actor,'from_learner_id',p_guest,'workspace_id',p_workspace,'scopes',claimed_keys);
END $$;

REVOKE ALL ON FUNCTION claim_annotation_scope_before_deferred_ownership_v1(uuid,text,uuid,text) FROM PUBLIC;
CREATE FUNCTION claim_pending_guest_scope_v1(p_guest uuid,p_workspace uuid,p_bank_scope text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE uid uuid:=app_current_user_id(); actor uuid:=app_current_learner_id(); token text;
BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 PERFORM pg_advisory_xact_lock(hashtextextended('annotation-owner:'||p_guest::text,0));
 IF uid IS NULL OR actor IS NULL OR p_guest IS NULL OR NOT EXISTS(SELECT 1 FROM learners WHERE id=actor AND user_id=uid)
 THEN RAISE EXCEPTION 'authentication_required'; END IF;
 PERFORM assert_user_access_v1(uid);
 SELECT g.token_hash INTO token FROM pending_guest_saves h JOIN guest_sessions g ON g.learner_id=h.guest_learner_id
 WHERE h.guest_learner_id=p_guest AND h.user_id=uid FOR SHARE OF h;
 IF NOT FOUND THEN RAISE EXCEPTION 'guest_save_not_found'; END IF;
 RETURN claim_annotation_scope_v1(p_guest,token,p_workspace,p_bank_scope);
END $$;
REVOKE ALL ON FUNCTION claim_pending_guest_scope_v1(uuid,uuid,text) FROM PUBLIC;
