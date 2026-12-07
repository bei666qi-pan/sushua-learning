-- The first learning result is smaller than a normal eight-question batch.
-- Historical prices and already delivered quantities retain their ledger.
DO $$ DECLARE definition text;boundary text;BEGIN
 definition:=pg_get_functiondef('energy_work_allow_before_notes_v1(text,uuid,bigint)'::regprocedure);
 boundary:='least(8,coalesce(prep.requested_count,8))';
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'first_question_reservation_boundary_missing';END IF;
 EXECUTE replace(definition,boundary,'least(3,coalesce(prep.requested_count,3))');
END $$;

-- Only the explicitly linked parse request can fund an import's first batch.
CREATE FUNCTION energy_preparation_budget_v2(p_preparation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE request uuid;BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 SELECT l.request_id INTO request FROM learning_preparations p
 JOIN jobs j ON j.resource_id=p.document_version_id AND j.workspace_id=p.workspace_id
  AND j.learner_id=p.learner_id AND j.type='document.parse'
 JOIN energy_work_links l ON l.source='job' AND l.resource_id=j.id AND l.learner_id=p.learner_id
 JOIN energy_usage_requests u ON u.request_id=l.request_id
 WHERE p.id=p_preparation AND p.learner_id=app_current_learner_id() AND p.round_number=0
 ORDER BY j.requested_at DESC LIMIT 1;
 IF request IS NULL THEN RETURN NULL;END IF;
 RETURN energy_usage_balance_v2(request);
END $$;

-- Source indexing must hand its hold to the first learning result. Other user
-- requests cannot consume that balance between parsing and generation.
CREATE FUNCTION energy_usage_finish_v2(p_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE keep_hold boolean;BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 IF NOT EXISTS(SELECT 1 FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id
  JOIN energy_usage_requests u ON u.request_id=r.id
  WHERE r.id=p_request AND a.learner_id=app_current_learner_id()) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 SELECT EXISTS(
  SELECT 1 FROM energy_work_links l JOIN jobs j ON j.id=l.resource_id AND l.source='job'
  JOIN document_versions v ON v.id=j.resource_id AND v.workspace_id=j.workspace_id
  JOIN learning_preparations p ON p.document_version_id=v.id AND p.workspace_id=v.workspace_id
   AND p.learner_id=j.learner_id AND p.round_number=0
  WHERE l.request_id=p_request AND j.type='document.parse' AND v.ir_indexed_at IS NOT NULL
   AND p.state IN('waiting','running') AND (p.generate_questions OR p.generate_notes)
   AND NOT EXISTS(SELECT 1 FROM learning_generation_items i WHERE i.preparation_id=p.id AND i.question_version_id IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM course_jobs n WHERE n.learner_id=p.learner_id AND n.workspace_id=p.workspace_id
    AND n.input->>'usageParentDocument'=v.id::text AND n.input->>'mode'='material-summary' AND n.result IS NOT NULL)
 ) INTO keep_hold;
 PERFORM energy_usage_record_v2(p_request,'[]'::jsonb,false,NOT keep_hold);
END $$;

-- All completion paths use the same release policy, including worker terminal hooks.
DO $$ DECLARE definition text;boundary text;legacy_note text;BEGIN
 definition:=pg_get_functiondef('energy_work_finish_v1(text,uuid,boolean)'::regprocedure);
 boundary:='PERFORM energy_usage_record_v2(r.id,''[]''::jsonb,false,true);RETURN;';
 IF position(boundary IN definition)>0 THEN
  definition:=replace(definition,boundary,'PERFORM energy_usage_finish_v2(r.id);RETURN;');
 ELSIF position('IF EXISTS(SELECT 1 FROM energy_usage_requests WHERE request_id=r.id)' IN definition)=0
  AND position('IF NOT FOUND THEN RETURN;END IF;' IN definition)>0 THEN
  -- Some production databases have the migration recorded but lack its v2
  -- terminal branch. Restore only that known boundary, without changing rows.
  definition:=replace(definition,'IF NOT FOUND THEN RETURN;END IF;',$patch$IF NOT FOUND THEN RETURN;END IF;
 IF EXISTS(SELECT 1 FROM energy_usage_requests WHERE request_id=r.id) THEN
  PERFORM energy_usage_finish_v2(r.id);RETURN;
 END IF;$patch$);
 ELSE RAISE EXCEPTION 'usage_finish_handoff_boundary_missing';END IF;
 legacy_note:='IF c.result IS NOT NULL THEN qty:=coalesce(r.metered_quantity,r.authorized_quantity);END IF;';
 IF position(legacy_note IN definition)>0 THEN
  definition:=replace(definition,legacy_note,$patch$IF c.result IS NOT NULL THEN
  qty:=CASE WHEN c.note_delivery->>'version'='1'
   THEN ceil((c.note_delivery->>'sourceChars')::numeric/1000)::bigint
   ELSE coalesce(r.metered_quantity,r.authorized_quantity) END;
 END IF;$patch$);
 ELSIF position('c.note_delivery->>''version''=''1''' IN definition)=0 THEN
  RAISE EXCEPTION 'summary_energy_boundary_missing';
 END IF;
 EXECUTE definition;
END $$;

CREATE FUNCTION energy_import_terminal_v2() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE request uuid;old_learner text;BEGIN
 IF NEW.state=OLD.state OR NEW.state NOT IN('complete','partial','failed','paused','cancelled') THEN RETURN NEW;END IF;
 old_learner:=current_setting('app.learner_id',true);
 PERFORM set_config('app.learner_id',NEW.learner_id::text,true);
 FOR request IN SELECT DISTINCT l.request_id FROM jobs j
  JOIN energy_work_links l ON l.source='job' AND l.resource_id=j.id AND l.learner_id=j.learner_id
  JOIN energy_usage_requests u ON u.request_id=l.request_id
  WHERE j.resource_id=NEW.document_version_id AND j.workspace_id=NEW.workspace_id
   AND j.learner_id=NEW.learner_id AND j.type='document.parse'
 LOOP PERFORM energy_usage_finish_v2(request);END LOOP;
 PERFORM set_config('app.learner_id',coalesce(old_learner,''),true);
 RETURN NEW;
END $$;
CREATE TRIGGER energy_import_terminal AFTER UPDATE OF state ON learning_preparations
FOR EACH ROW EXECUTE FUNCTION energy_import_terminal_v2();

REVOKE ALL ON FUNCTION energy_preparation_budget_v2(uuid),energy_usage_finish_v2(uuid),energy_import_terminal_v2() FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_preparation_budget_v2(uuid),energy_usage_finish_v2(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
