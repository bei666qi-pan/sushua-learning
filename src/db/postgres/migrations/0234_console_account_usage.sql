-- Report from the existing observation/energy facts; never infer spending from balance changes.
CREATE INDEX energy_ledger_settlement_usage ON energy_ledger(account_id,request_id,id) INCLUDE(note,created_at) WHERE kind='settle';

CREATE FUNCTION console_account_usage_v1(p_learner uuid,p_days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz;
BEGIN
 IF p_days IS NULL OR p_days NOT IN(1,7,30,90) THEN RAISE EXCEPTION 'invalid_presence_range'; END IF;
 since:=(((now() AT TIME ZONE 'Asia/Shanghai')::date-(p_days-1))::timestamp AT TIME ZONE 'Asia/Shanghai');
 RETURN (
  WITH ids AS MATERIALIZED(SELECT id FROM console_identities_v1() WHERE canonical_id=p_learner),
  accounts AS MATERIALIZED(
   SELECT a.id FROM energy_accounts a WHERE a.learner_id IN(SELECT id FROM ids)
    OR a.user_id IN(SELECT l.user_id FROM learners l JOIN ids i ON i.id=l.id)
  ), settlements AS (
   -- Settlement notes store cumulative request cost. Difference the FULL request history
   -- before applying the time filter, so partial/resumed work never counts twice.
   SELECT created_at,note::bigint-lag(note::bigint,1,0::bigint) OVER(PARTITION BY request_id ORDER BY id) AS points
   FROM energy_ledger WHERE account_id IN(SELECT id FROM accounts) AND kind='settle'
  )
  SELECT jsonb_build_object(
   'activeSecondsTotal',(SELECT coalesce(sum(a.active_seconds),0) FROM learner_activity_days a JOIN ids i ON i.id=a.learner_id WHERE a.day<=(now() AT TIME ZONE 'Asia/Shanghai')::date),
   'energySpentRange',coalesce(sum(points) FILTER(WHERE created_at>=since AND created_at<=now()),0),
   'energySpentTotal',coalesce(sum(points) FILTER(WHERE created_at<=now()),0)
  ) FROM settlements
 );
END $$;
REVOKE ALL ON FUNCTION console_account_usage_v1(uuid,integer) FROM PUBLIC;

ALTER FUNCTION admin_presence_v1(text,integer,text,integer) RENAME TO admin_presence_before_account_usage_v1;
CREATE FUNCTION admin_presence_v1(p_state text,p_page integer,p_learner text,p_days integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 result:=admin_presence_before_account_usage_v1(p_state,p_page,p_learner,p_days);
 RETURN result||jsonb_build_object('items',coalesce((
  SELECT jsonb_agg(item||jsonb_build_object('accountUsage',console_account_usage_v1(n.learner_id,p_days)) ORDER BY ordinal)
  FROM jsonb_array_elements(result->'items') WITH ORDINALITY t(item,ordinal)
  JOIN learner_observation_names n ON 'u'||n.number=item->>'ref'
 ),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION admin_presence_v1(text,integer,text,integer) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'admin_presence_before_account_usage_v1(text,integer,text,integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION admin_presence_v1(text,integer,text,integer) TO %I',r.rolname);
 END LOOP;
END $$;
