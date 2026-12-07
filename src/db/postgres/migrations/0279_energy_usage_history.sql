-- Customer history shows one cumulative charge per v2 request. Raw reservation,
-- settlement and refund events remain available to administrators and audits.
CREATE FUNCTION energy_usage_history_v2(p_account uuid,p_page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;BEGIN
 IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 5000 OR NOT EXISTS(SELECT 1 FROM energy_accounts WHERE id=p_account AND learner_id=app_current_learner_id()) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 WITH history AS (
  SELECT l.id,l.kind,l.daily_delta,l.bonus_delta,l.note,l.created_at
  FROM energy_ledger l WHERE l.account_id=p_account AND NOT EXISTS(SELECT 1 FROM energy_usage_requests u WHERE u.request_id=l.request_id)
  UNION ALL
  SELECT max(l.id),'usage',sum(l.daily_delta)+r.held_daily,sum(l.bonus_delta)+r.held_bonus,r.kind,max(l.created_at)
  FROM energy_requests r JOIN energy_usage_requests u ON u.request_id=r.id JOIN energy_ledger l ON l.request_id=r.id AND l.account_id=r.account_id
  WHERE r.account_id=p_account AND r.spent>0 GROUP BY r.id
 ), page AS (SELECT id,kind,daily_delta AS "dailyDelta",bonus_delta AS "bonusDelta",note,created_at AS "createdAt" FROM history ORDER BY id DESC OFFSET(p_page-1)*20 LIMIT 20)
 SELECT coalesce(jsonb_agg(page ORDER BY id DESC),'[]'::jsonb) INTO result FROM page;
 RETURN result;
END $$;
ALTER FUNCTION energy_read_v1(integer) RENAME TO energy_read_before_usage_history_v2;
CREATE FUNCTION energy_read_v1(p_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;BEGIN
 result:=energy_read_before_usage_history_v2(p_page);
 RETURN result||jsonb_build_object('ledger',energy_usage_history_v2((result->>'accountId')::uuid,p_page));
END $$;
REVOKE ALL ON FUNCTION energy_usage_history_v2(uuid,integer),energy_read_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_before_usage_history_v2(integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_read_v1(integer) TO %I',r.rolname);
 END LOOP;
END $$;
