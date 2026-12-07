-- Old reservation functions are implementation details of the current
-- SECURITY DEFINER entry point; direct calls bypass its replay protection.
DO $$
DECLARE f record; grantee record;
BEGIN
 FOR f IN
  SELECT p.oid::regprocedure AS signature, p.proowner, p.proacl
  FROM pg_proc p
  WHERE p.oid IN (
   'reserve_model_budget_v1(uuid,integer,uuid,text,text,text)'::regprocedure,
   'reserve_model_budget_before_preparation_v2(uuid,integer,uuid,text,text,text,text)'::regprocedure,
   'reserve_model_budget_before_energy_v2(uuid,integer,uuid,text,text,text,text)'::regprocedure,
   'reserve_model_budget_before_unknown_fence_v2(uuid,integer,uuid,text,text,text,text)'::regprocedure
  )
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.signature);
  FOR grantee IN
   SELECT DISTINCT r.rolname
   FROM aclexplode(coalesce(f.proacl, acldefault('f',f.proowner))) a
   JOIN pg_roles r ON r.oid=a.grantee
   WHERE a.privilege_type='EXECUTE' AND a.grantee<>f.proowner
  LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f.signature, grantee.rolname);
  END LOOP;
 END LOOP;
END $$;
