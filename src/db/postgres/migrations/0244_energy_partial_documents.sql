-- Keep the existing ledger and row-lock order; only divisible document work may
-- use a funded prefix. Atomic operations still require their whole reservation.
CREATE FUNCTION energy_work_allow_v1(p_source text,p_id uuid,p_quantity bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;a energy_accounts%ROWTYPE;qty bigint;prep learning_preparations%ROWTYPE;old_policy text;frozen jsonb;BEGIN
 IF p_quantity IS NULL OR p_quantity NOT BETWEEN 0 AND 86400000 THEN RAISE EXCEPTION 'invalid_energy_quantity';END IF;
 SELECT e.* INTO r FROM energy_requests e JOIN energy_work_links w ON w.request_id=e.id
 WHERE w.source=p_source AND w.resource_id=p_id AND w.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RETURN NULL;END IF;
 PERFORM assert_learner_access_v1(app_current_learner_id());
 PERFORM energy_refresh_v1(r.account_id);
 SELECT * INTO a FROM energy_accounts WHERE id=r.account_id FOR UPDATE;
 SELECT * INTO r FROM energy_requests WHERE id=r.id FOR UPDATE;
 IF r.kind<>'document' THEN RAISE EXCEPTION 'invalid_energy_work';END IF;
 -- Protect enough energy for the first real question batch in the same account
 -- transaction. Parsing cannot consume the points needed to close the loop.
 SELECT p.* INTO prep FROM learning_preparations p JOIN jobs j ON j.resource_id=p.document_version_id AND j.workspace_id=p.workspace_id
 WHERE p_source='job' AND j.id=p_id AND p.learner_id=app_current_learner_id() AND p.document_kind IN('material','auto')
 ORDER BY p.round_number DESC,p.created_at DESC LIMIT 1;
 IF FOUND THEN
  SELECT policy INTO frozen FROM energy_policy_snapshots WHERE source='learning_preparations' AND resource_id=prep.id;
  old_policy:=current_setting('app.energy_policy',true);PERFORM set_config('app.energy_policy',coalesce(frozen::text,''),true);
  BEGIN
   PERFORM energy_reserve_v1('preparation:'||prep.id::text||':'||prep.round_number::text,'questions',least(8,coalesce(prep.requested_count,8)),true);
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'energy_insufficient' THEN RAISE;END IF;
   PERFORM set_config('app.energy_policy',coalesce(old_policy,''),true);
   UPDATE energy_requests SET required_quantity=greatest(coalesce(required_quantity,0),p_quantity) WHERE id=r.id;
   RETURN jsonb_build_object('quantity',0,'requestId',r.id);
  END;
  PERFORM set_config('app.energy_policy',coalesce(old_policy,''),true);
  SELECT * INTO a FROM energy_accounts WHERE id=r.account_id;
 END IF;
 qty:=CASE WHEN r.unlimited THEN p_quantity ELSE least(p_quantity,
  floor((a.daily+a.bonus+r.spent+r.held_daily+r.held_bonus)::numeric/(r.price->>'points')::integer)::bigint*(r.price->>'units')::integer) END;
 PERFORM energy_reserve_v1(r.request_key,r.kind,qty,true);
 UPDATE energy_requests SET authorized_quantity=greatest(delivered_quantity,qty),
  metered_quantity=greatest(coalesce(metered_quantity,0),qty),
  required_quantity=CASE WHEN qty<p_quantity THEN greatest(coalesce(required_quantity,0),p_quantity) ELSE NULL END WHERE id=r.id;
 RETURN jsonb_build_object('quantity',qty,'requestId',r.id);
END $$;
REVOKE ALL ON FUNCTION energy_work_allow_v1(text,uuid,bigint) FROM PUBLIC;
DO $$ DECLARE role_record record;definition text;previous text;BEGIN
 FOR role_record IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_require_v1(text,uuid,bigint)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_work_allow_v1(text,uuid,bigint) TO %I',role_record.rolname);
 END LOOP;
 -- A preparation holds the current generation batch plus previous delivery,
 -- rather than requiring the entire requested result before its first batch.
 definition:=pg_get_functiondef('energy_work_begin_v1(text,uuid)'::regprocedure);previous:=definition;
 definition:=replace(definition,'SELECT greatest(target_count,coalesce(target_questions,0)),round_number INTO qty,round FROM learning_preparations WHERE id=prep;',
  'SELECT round_number INTO round FROM learning_preparations WHERE id=prep;qty:=coalesce(qty,1)+coalesce((SELECT e.delivered_quantity FROM energy_requests e JOIN energy_accounts a ON a.id=e.account_id WHERE a.learner_id=lid AND e.request_key=''preparation:''||prep::text||'':''||round::text),0);');
 definition:=replace(definition,'p_source=''work'');','p_source=''work'' OR kind=''questions'');');
 IF definition=previous THEN RAISE EXCEPTION 'energy_batch_boundary_not_found';END IF;
 EXECUTE definition;
 -- A partially delivered parent is also resumable through the original parse.
 definition:=pg_get_functiondef('energy_resume_v1(uuid)'::regprocedure);
 definition:=replace(definition,' RETURN result;', $resume$
 -- Frozen partial sources stay readable until the owner explicitly funds the tail.
 UPDATE document_versions dv SET status='scanned'
 WHERE dv.status='ready' AND EXISTS(SELECT 1 FROM jobs j JOIN energy_work_links l ON l.resource_id=j.id AND l.source='job'
  WHERE l.request_id=r.id AND j.type='document.parse' AND j.state='queued' AND j.resource_id=dv.id AND j.workspace_id=dv.workspace_id);
 UPDATE documents d SET parse_status='parsing' WHERE EXISTS(SELECT 1 FROM document_versions dv WHERE dv.document_id=d.id AND dv.id=d.current_version_id AND dv.status='scanned');
 UPDATE learning_preparations p SET state=CASE WHEN EXISTS(SELECT 1 FROM learning_batches b WHERE b.preparation_id=p.id) THEN 'running' ELSE 'waiting' END,error_code=NULL,lease_until=NULL,updated_at=now()
 WHERE p.learner_id=app_current_learner_id() AND p.state IN('complete','partial','failed','paused')
  AND EXISTS(SELECT 1 FROM energy_work_links l JOIN jobs j ON j.id=l.resource_id WHERE l.request_id=r.id AND l.source='job'
   AND j.state='queued' AND j.type='document.parse' AND j.resource_id=p.document_version_id AND j.workspace_id=p.workspace_id);
 RETURN result;$resume$);
 EXECUTE definition;
END $$;
