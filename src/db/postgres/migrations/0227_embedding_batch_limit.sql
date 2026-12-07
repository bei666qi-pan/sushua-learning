-- The Coding Plan Embeddings API rejects input arrays above ten entries.
CREATE OR REPLACE FUNCTION claim_library_embeddings_v1() RETURNS TABLE(id uuid,workspace_id uuid,document_version_id uuid,learner_id uuid,lease_token uuid,text_content text)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE target uuid;target_version uuid;token uuid:=gen_random_uuid();
BEGIN
 -- A worker crash after sending may have consumed quota: do not replay it.
 UPDATE library_embedding_calls a SET state='unknown',error_code='embedding_worker_interrupted',finished_at=now() WHERE a.state='reserved' AND a.id IN(SELECT c.call_id FROM library_embedding_chunks c WHERE c.state='running' AND c.lease_until<now());
 UPDATE library_embedding_chunks c SET state='unknown',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE c.state='running' AND c.lease_until<now();
 SELECT c.workspace_id,c.document_version_id INTO target,target_version FROM library_embedding_chunks c JOIN blocks b ON b.id=c.block_id AND b.deleted_at IS NULL AND b.source_hash=c.source_hash
 JOIN documents d ON d.current_version_id=c.document_version_id AND d.deleted_at IS NULL
 JOIN document_versions v ON v.id=d.current_version_id AND v.status='ready'
 JOIN workspaces w ON w.id=c.workspace_id AND w.deleted_at IS NULL
 JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=w.created_by_learner_id AND m.role IN('owner','editor')
 JOIN learners l ON l.id=w.created_by_learner_id
 WHERE c.state='queued' AND c.run_after<=now() AND c.attempts<3
 AND NOT EXISTS(SELECT 1 FROM account_access a WHERE a.user_id=l.user_id AND a.banned)
 AND EXISTS(SELECT 1 FROM learner_feature_consents s WHERE s.learner_id=w.created_by_learner_id AND s.feature='site_ai' AND s.revoked_at IS NULL)
 ORDER BY c.run_after,c.created_at FOR UPDATE OF c SKIP LOCKED LIMIT 1;
 IF target IS NULL THEN RETURN;END IF;
 RETURN QUERY WITH picked AS(
  SELECT c.id FROM library_embedding_chunks c JOIN blocks b ON b.id=c.block_id AND b.deleted_at IS NULL AND b.source_hash=c.source_hash
  JOIN documents d ON d.current_version_id=c.document_version_id AND d.deleted_at IS NULL
  JOIN document_versions v ON v.id=d.current_version_id AND v.status='ready'
  WHERE c.workspace_id=target AND c.document_version_id=target_version AND c.state='queued' AND c.run_after<=now() AND c.attempts<3
  ORDER BY c.created_at,c.block_id,c.start_character FOR UPDATE OF c SKIP LOCKED LIMIT 10
 ),updated AS(
  UPDATE library_embedding_chunks c SET state='running',attempts=c.attempts+1,lease_token=token,lease_until=now()+interval '2 minutes',updated_at=now()
  WHERE c.id IN(SELECT p.id FROM picked p) RETURNING c.*
 ) SELECT u.id,u.workspace_id,u.document_version_id,w.created_by_learner_id,token,u.text_content FROM updated u JOIN workspaces w ON w.id=u.workspace_id ORDER BY u.block_id,u.start_character;
END $$;

-- A rejected oversize batch produced no vectors; retain its audit and retry
-- under the corrected limit. Unknown external outcomes remain untouched.
UPDATE library_embedding_chunks c SET state='queued',attempts=0,run_after=now(),call_id=NULL,updated_at=now()
WHERE c.state='failed' AND c.call_id IN(
 SELECT a.id FROM library_embedding_calls a JOIN library_embedding_chunks b ON b.call_id=a.id
 WHERE a.state='rejected' AND a.error_code='embedding_http_400' GROUP BY a.id HAVING count(*)>10
);
