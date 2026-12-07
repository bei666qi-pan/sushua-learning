-- Read only the accepted job identity; generation inputs remain private to audited functions.
CREATE FUNCTION read_section_flashcard_job_v1(p_session uuid,p_section uuid,p_document uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT l.resource_id
 FROM course_note_sections n
 JOIN course_section_learning l ON l.section_id=n.id AND l.workspace_id=n.workspace_id AND l.learner_id=n.learner_id AND l.kind='cards'
 JOIN jobs j ON j.id=l.resource_id AND j.workspace_id=l.workspace_id AND j.learner_id=l.learner_id AND j.type='flashcards.generate'
 JOIN flashcard_generation_requests g ON g.job_id=j.id AND g.workspace_id=j.workspace_id AND g.document_version_id=n.document_version_id
 JOIN workspaces w ON w.id=n.workspace_id AND w.created_by_learner_id=n.learner_id AND w.deleted_at IS NULL
 WHERE n.id=p_section AND n.session_id=p_session AND n.document_version_id=p_document
 AND n.workspace_id=app_current_workspace_id() AND n.learner_id=app_current_learner_id()
 AND app_learning_workspace_active(n.workspace_id)
 ORDER BY l.created_at DESC,l.resource_id DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION read_section_flashcard_job_v1(uuid,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_note_sections','SELECT') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION read_section_flashcard_job_v1(uuid,uuid,uuid) TO %I',r.rolname);
 END LOOP;
END $$;
