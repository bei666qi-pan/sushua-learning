-- Ownership transfer updates a whole graph, including session-bound recordings.
-- Leave normal writes immediate; only the claim transaction defers these checks.
DO $$ DECLARE c record;BEGIN
 FOR c IN
  SELECT con.conname,ns.nspname,t.relname FROM pg_constraint con
  JOIN pg_class t ON t.oid=con.conrelid JOIN pg_namespace ns ON ns.oid=t.relnamespace
  WHERE con.contype='f' AND ns.nspname='public' AND t.relkind='r' AND cardinality(con.conkey)>1 AND NOT con.condeferrable
   AND EXISTS(SELECT 1 FROM unnest(con.conkey) n JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=n WHERE a.attname='learner_id')
   AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attname='workspace_id' AND NOT a.attisdropped)
 LOOP
  EXECUTE format('ALTER TABLE %I.%I ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE',c.nspname,c.relname,c.conname);
 END LOOP;
END $$;
ALTER FUNCTION claim_annotation_scope_v1(uuid,text,uuid,text) RENAME TO claim_annotation_scope_before_deferred_ownership_v1;
CREATE FUNCTION claim_annotation_scope_v1(p_guest uuid,p_token text,p_workspace uuid,p_bank_scope text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;BEGIN
 SET CONSTRAINTS ALL DEFERRED;
 result:=claim_annotation_scope_before_deferred_ownership_v1(p_guest,p_token,p_workspace,p_bank_scope);
 -- Surface any broken ownership relation before acknowledging the claim.
 SET CONSTRAINTS ALL IMMEDIATE;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION claim_annotation_scope_v1(uuid,text,uuid,text) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_annotation_scope_before_deferred_ownership_v1(uuid,text,uuid,text)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_annotation_scope_v1(uuid,text,uuid,text) TO %I',r.rolname);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION claim_annotation_scope_before_deferred_ownership_v1(uuid,text,uuid,text) FROM %I',r.rolname);
 END LOOP;
END $$;
