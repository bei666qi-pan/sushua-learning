-- Authorized quantity is a historical ceiling, not proof that its hold still
-- exists after partial delivery. Recovery must compare the actually funded sum.
DO $$ DECLARE definition text;boundary text;BEGIN
 definition:=pg_get_functiondef('energy_reserve_v1(text,text,bigint,boolean)'::regprocedure);
 boundary:='IF p_quantity<=r.authorized_quantity AND (r.state=''held'' OR r.spent>=(CASE WHEN r.unlimited THEN 0 ELSE ceil(p_quantity::numeric/(r.price->>''units'')::integer)::bigint*(r.price->>''points'')::integer END)) THEN RETURN r.id;END IF;';
 IF position(boundary IN definition)=0 THEN RAISE EXCEPTION 'usage_funded_boundary_not_found';END IF;
 EXECUTE replace(definition,boundary,'IF p_quantity<=r.authorized_quantity AND r.spent+r.held_daily+r.held_bonus>=(CASE WHEN r.unlimited THEN 0 ELSE ceil(p_quantity::numeric/(r.price->>''units'')::integer)::bigint*(r.price->>''points'')::integer END) THEN RETURN r.id;END IF;');
END $$;
CREATE FUNCTION energy_usage_need_v2(p_request uuid,p_usage jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;rates jsonb;points bigint;BEGIN
 SELECT e.* INTO r FROM energy_requests e JOIN energy_accounts a ON a.id=e.account_id WHERE e.id=p_request AND a.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 PERFORM 1 FROM energy_accounts WHERE id=r.account_id FOR UPDATE;
 SELECT u.rates INTO STRICT rates FROM energy_usage_requests u WHERE u.request_id=p_request;
 points:=energy_usage_cost_v2(p_usage,rates);
 UPDATE energy_requests SET required_quantity=greatest(coalesce(required_quantity,0),points) WHERE id=p_request;
END $$;
CREATE OR REPLACE FUNCTION energy_pending_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH pending AS (
  SELECT r.id,r.kind,r.required_quantity,r.authorized_quantity,
   ceil(r.required_quantity::numeric/(r.price->>'units')::integer)*(r.price->>'points')::integer-r.spent-r.held_daily-r.held_bonus AS points
  FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id
  WHERE a.learner_id=app_current_learner_id() AND r.required_quantity>r.authorized_quantity AND NOT EXISTS(SELECT 1 FROM energy_usage_requests u WHERE u.request_id=r.id)
  UNION ALL
  SELECT r.id,r.kind,r.required_quantity,r.spent+r.held_daily+r.held_bonus,r.required_quantity-r.spent-r.held_daily-r.held_bonus
  FROM energy_requests r JOIN energy_accounts a ON a.id=r.account_id JOIN energy_usage_requests u ON u.request_id=r.id
  WHERE a.learner_id=app_current_learner_id() AND NOT r.unlimited AND r.required_quantity>r.spent+r.held_daily+r.held_bonus
 ) SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'requiredQuantity',required_quantity,'authorizedQuantity',authorized_quantity,'points',points)),'[]'::jsonb) FROM pending
$$;
REVOKE ALL ON FUNCTION energy_usage_need_v2(uuid,jsonb) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_begin_v1(text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_usage_need_v2(uuid,jsonb) TO %I',r.rolname);
 END LOOP;
END $$;
