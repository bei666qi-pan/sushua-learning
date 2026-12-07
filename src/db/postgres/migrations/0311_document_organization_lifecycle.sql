-- Only transformed prose is billed by the legacy ledger; verbatim source units are free.
DO $$ DECLARE definition text;old_text text:='FROM course_document_edits e WHERE e.job_id=c.id AND e.state=''applied'';';BEGIN
 definition:=pg_get_functiondef('energy_work_finish_v1(text,uuid,boolean)'::regprocedure);
 IF position(old_text IN definition)=0 THEN RAISE EXCEPTION 'document_energy_boundary_missing';END IF;
 definition:=replace(definition,'jsonb_array_elements(e.snapshot->''sources'') part)','jsonb_array_elements(e.snapshot->''sources'') part WHERE coalesce(part->>''blockType'',''paragraph'') NOT IN(''table'',''formula'',''image'',''code'',''unknown''))');
 EXECUTE replace(definition,old_text,'FROM course_document_edits e WHERE e.job_id=c.id AND e.content IS NOT NULL;');
END $$;
CREATE INDEX course_document_organization_source ON course_jobs((input->>'documentVersionId')) WHERE input->>'mode'='document-organize';
CREATE FUNCTION erase_document_organization_v1() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 DELETE FROM course_jobs WHERE workspace_id=OLD.workspace_id AND input->>'mode'='document-organize' AND input->>'documentVersionId'=OLD.id::text;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION erase_document_organization_v1() FROM PUBLIC;
CREATE TRIGGER document_organization_erasure BEFORE DELETE ON document_versions FOR EACH ROW EXECUTE FUNCTION erase_document_organization_v1();
