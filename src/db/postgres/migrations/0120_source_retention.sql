-- Originals are temporary; normalized source blocks and learning records remain.
-- Existing uploads receive a fresh recovery window when this migration is applied.
ALTER TABLE source_assets
 ADD COLUMN original_expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
 ADD COLUMN original_prepared_at timestamptz,
 ADD COLUMN original_retention_state text NOT NULL DEFAULT 'retained'
   CHECK(original_retention_state IN ('retained','purging','purged')),
 ADD COLUMN original_purge_token uuid,
 ADD COLUMN original_purge_lease_until timestamptz,
 ADD COLUMN original_removed_at timestamptz;
CREATE INDEX source_assets_expiring_originals ON source_assets(original_expires_at,id)
 WHERE kind='original' AND original_retention_state<>'purged';

CREATE FUNCTION claim_expired_originals_v1(p_token uuid) RETURNS SETOF source_assets
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF p_token IS NULL THEN RAISE EXCEPTION 'invalid_retention_claim'; END IF;
 UPDATE source_assets sa SET original_prepared_at=now(),
   original_expires_at=least(sa.original_expires_at,now()+interval '24 hours')
 FROM learning_preparations p JOIN document_versions dv ON dv.id=p.document_version_id AND dv.workspace_id=p.workspace_id
 WHERE sa.document_version_id=p.document_version_id AND sa.workspace_id=p.workspace_id
 AND sa.kind='original' AND sa.original_retention_state='retained' AND sa.original_prepared_at IS NULL
 AND p.state='complete' AND dv.status='ready' AND dv.ir_indexed_at IS NOT NULL;
 RETURN QUERY UPDATE source_assets sa SET original_retention_state='purging',
 original_purge_token=p_token,original_purge_lease_until=now()+interval '5 minutes'
 WHERE sa.id IN (
  SELECT s.id FROM source_assets s
  WHERE s.kind='original' AND s.original_retention_state<>'purged'
  AND s.original_expires_at<=now()
  AND (s.original_purge_lease_until IS NULL OR s.original_purge_lease_until<now())
  AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.workspace_id=s.workspace_id
    AND j.resource_id IN (s.document_version_id,s.id)
    AND j.state IN ('queued','running','cancel_requested'))
  ORDER BY s.original_expires_at,s.id LIMIT 5 FOR UPDATE OF s SKIP LOCKED
 ) RETURNING sa.*;
END $$;
CREATE FUNCTION finish_original_retention_v1(p_asset uuid,p_token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 UPDATE source_assets SET original_retention_state='purged',original_removed_at=now(),
 original_purge_lease_until=NULL,original_purge_token=NULL
 WHERE id=p_asset AND original_retention_state='purging' AND original_purge_token=p_token;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION claim_expired_originals_v1(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION finish_original_retention_v1(uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_learning_preparations_v1(integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION claim_expired_originals_v1(uuid),finish_original_retention_v1(uuid,uuid) TO %I',r.rolname);
 END LOOP;
END $$;
