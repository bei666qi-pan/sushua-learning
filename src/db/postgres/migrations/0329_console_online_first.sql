-- Rank live accounts before pagination and preserve the same order in the JSON response.
DO $$ DECLARE definition text; BEGIN
 definition:=pg_get_functiondef('admin_presence_before_account_usage_v1(text,integer,text,integer)'::regprocedure);
 IF position('ORDER BY substring(ref FROM 2)::bigint DESC' IN definition)=0
 OR position('ORDER BY substring(p.ref FROM 2)::bigint DESC' IN definition)=0
 THEN RAISE EXCEPTION 'presence_online_order_boundary_missing'; END IF;
 definition:=replace(definition,'ORDER BY substring(ref FROM 2)::bigint DESC',
  'ORDER BY online DESC,substring(ref FROM 2)::bigint DESC');
 definition:=replace(definition,'ORDER BY substring(p.ref FROM 2)::bigint DESC',
  'ORDER BY p.online DESC,substring(p.ref FROM 2)::bigint DESC');
 EXECUTE definition;
END $$;
