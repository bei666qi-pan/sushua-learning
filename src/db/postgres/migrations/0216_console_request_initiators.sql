-- Preserve the submitter independently from the workspace owner.
ALTER TABLE documents ADD COLUMN created_by_learner_id uuid REFERENCES learners(id);
UPDATE documents d SET created_by_learner_id=u.learner_id
FROM (
 SELECT DISTINCT ON(v.document_id) v.document_id,j.learner_id
 FROM document_versions v JOIN source_assets a ON a.document_version_id=v.id AND a.workspace_id=v.workspace_id AND a.kind='original'
 JOIN jobs j ON j.resource_id=a.id AND j.workspace_id=a.workspace_id AND j.type='file.scan'
 WHERE v.version=1 ORDER BY v.document_id,j.requested_at,j.id
) u WHERE u.document_id=d.id;
ALTER TABLE documents ALTER COLUMN created_by_learner_id SET DEFAULT app_current_learner_id();

CREATE FUNCTION console_request_initiator_v1(p_source text,p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH actor AS (
  SELECT CASE p_source
   WHEN 'preparation' THEN (SELECT learner_id FROM learning_preparations WHERE id=p_id)
   WHEN 'course' THEN coalesce((SELECT learner_id FROM course_sessions WHERE id=p_id),(SELECT learner_id FROM course_jobs WHERE id=p_id))
   WHEN 'flashcards' THEN (SELECT learner_id FROM jobs WHERE id=p_id AND type='flashcards.generate')
   WHEN 'link' THEN (SELECT learner_id FROM course_link_batches WHERE id=p_id)
   WHEN 'document' THEN (SELECT created_by_learner_id FROM documents WHERE id=p_id)
  END AS learner_id
 )
 SELECT jsonb_build_object('ref','u'||n.number,
  'name',CASE WHEN l.user_id IS NULL THEN '游客'||n.number ELSE coalesce(nullif(u.name,''),'账号'||n.number) END,
  'kind',CASE WHEN l.user_id IS NULL THEN 'guest' ELSE 'registered' END)
 FROM actor a JOIN console_identities_v1() i ON i.id=a.learner_id
 JOIN learners l ON l.id=i.canonical_id JOIN learner_observation_names n ON n.learner_id=l.id
 LEFT JOIN users u ON u.id=l.user_id
$$;
REVOKE ALL ON FUNCTION console_request_initiator_v1(text,uuid) FROM PUBLIC;

-- Enrich only the paginated rows; keep counts, delivery and historical states intact.
DO $$ DECLARE definition text; previous text; BEGIN
 definition:=pg_get_functiondef('console_business_v2(integer,integer,text,text,uuid)'::regprocedure);
 previous:=definition;
 definition:=replace(definition,'SELECT f.*,','SELECT f.*,console_request_initiator_v1(f.source,f.id) AS initiator,');
 IF definition=previous THEN RAISE EXCEPTION 'console_request_initiator_not_updated'; END IF;
 EXECUTE definition;
END $$;
