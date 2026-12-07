-- Chapter bodies reuse ordinary artifacts and their version history. Roots never carry all bodies.
CREATE TABLE course_note_chapters (
 root_id uuid NOT NULL REFERENCES course_artifacts(id) ON DELETE CASCADE,
 chapter_id uuid NOT NULL REFERENCES course_artifacts(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 ordinal integer NOT NULL CHECK(ordinal>=0),topic text NOT NULL DEFAULT '',
 PRIMARY KEY(root_id,ordinal),UNIQUE(chapter_id),CHECK(root_id<>chapter_id),
 FOREIGN KEY(workspace_id,root_id) REFERENCES course_artifacts(workspace_id,id),
 FOREIGN KEY(workspace_id,chapter_id) REFERENCES course_artifacts(workspace_id,id)
);
ALTER TABLE course_note_chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_note_chapters FORCE ROW LEVEL SECURITY;
CREATE POLICY chapter_private ON course_note_chapters FOR ALL
 USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))
 WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL));
CREATE TRIGGER chapter_data_fence BEFORE INSERT OR UPDATE ON course_note_chapters FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write();
ALTER TABLE course_jobs ADD COLUMN error_code text,ADD COLUMN energy_need jsonb,ADD COLUMN resume_request_id uuid;
ALTER TABLE course_work_items ADD COLUMN error_code text,ADD COLUMN energy_need jsonb,ADD COLUMN resume_request_id uuid;
ALTER TABLE jobs ADD COLUMN energy_need jsonb;
ALTER TABLE course_note_drafts ADD COLUMN source_plan jsonb;
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_work_begin_legacy_v1(text,uuid)'::regprocedure);
 definition:=replace(definition,'qty:=CASE WHEN kind=''chat'' THEN 1 ELSE greatest(10,ceil(length(coalesce((c.input->''sourceNoteBody''->''content'')::text,''''))/1000.0)::bigint) END;',
 'qty:=CASE WHEN kind=''chat'' OR c.input->>''mode''=''material-summary'' THEN 1 ELSE greatest(10,ceil(length(coalesce((c.input->''sourceNoteBody''->''content'')::text,''''))/1000.0)::bigint) END;');
 EXECUTE definition;
END $$;

-- Notes-only imports must not reserve an unwanted question batch.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_work_allow_v1(text,uuid,bigint)'::regprocedure);
 definition:=replace(definition,' IF FOUND THEN'||chr(10)||'  SELECT policy INTO frozen',' IF FOUND AND coalesce(prep.generate_questions,true) THEN'||chr(10)||'  SELECT policy INTO frozen');
 EXECUTE definition;
END $$;
ALTER FUNCTION energy_work_allow_v1(text,uuid,bigint) RENAME TO energy_work_allow_before_notes_v1;
CREATE FUNCTION energy_work_allow_v1(p_source text,p_id uuid,p_quantity bigint) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE note_id uuid;BEGIN
 IF p_source='job' THEN
  SELECT n.id INTO note_id FROM jobs j JOIN learning_preparations p ON p.document_version_id=j.resource_id AND p.learner_id=j.learner_id
  JOIN course_jobs n ON n.input->>'documentVersionId'=p.document_version_id::text AND n.learner_id=p.learner_id AND n.workspace_id=p.workspace_id
  WHERE j.id=p_id AND j.learner_id=app_current_learner_id() AND j.type='document.parse' AND p.generate_notes AND NOT p.generate_questions
   AND n.input->>'noteLayout'='chapters-v1' AND n.result IS NULL LIMIT 1;
  IF note_id IS NOT NULL THEN PERFORM energy_work_begin_v1('course',note_id);END IF;
 END IF;
 RETURN energy_work_allow_before_notes_v1(p_source,p_id,p_quantity);
END $$;
REVOKE ALL ON FUNCTION energy_work_allow_v1(text,uuid,bigint) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_allow_before_notes_v1(text,uuid,bigint)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_work_allow_v1(text,uuid,bigint) TO %I',r.rolname);
 END LOOP;
END $$;

CREATE FUNCTION energy_work_budget_v1(p_source text,p_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r energy_requests%ROWTYPE;a energy_accounts%ROWTYPE;BEGIN
 PERFORM energy_read_v1(1);
 SELECT e.* INTO r FROM energy_requests e JOIN energy_work_links l ON l.request_id=e.id
 WHERE l.source=p_source AND l.resource_id=p_id AND l.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT * INTO STRICT a FROM energy_accounts WHERE id=r.account_id;
 RETURN jsonb_build_object('requestId',r.id,'quantity',CASE WHEN r.unlimited THEN 86400000 ELSE
 floor((a.daily+a.bonus+r.held_daily+r.held_bonus+r.spent)::numeric/(r.price->>'points')::integer)*(r.price->>'units')::integer END);
END $$;

-- A deliberate continue funds one verified next unit and resumes only that work.
CREATE FUNCTION energy_resume_work_v1(p_request uuid,p_source text,p_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE need jsonb;r energy_requests%ROWTYPE;t text;result jsonb;work_state text;BEGIN
 IF p_source NOT IN('course','work','job') THEN RAISE EXCEPTION 'invalid_energy_work';END IF;
 SELECT e.* INTO r FROM energy_requests e JOIN energy_work_links l ON l.request_id=e.id
 WHERE e.id=p_request AND l.source=p_source AND l.resource_id=p_id AND l.learner_id=app_current_learner_id();
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 PERFORM assert_learner_access_v1(app_current_learner_id());
 t:=CASE p_source WHEN 'course' THEN 'course_jobs' WHEN 'work' THEN 'course_work_items' ELSE 'jobs' END;
 EXECUTE format('SELECT energy_need,state::text FROM %I WHERE id=$1 AND learner_id=$2',t) INTO need,work_state USING p_id,app_current_learner_id();
 IF work_state IN('queued','running','complete','succeeded') THEN
  IF p_source='job' AND work_state='queued' THEN SELECT jsonb_agg(to_jsonb(j)) INTO result FROM jobs j WHERE id=p_id;RETURN result;END IF;
  RETURN '[]'::jsonb;
 END IF;
 IF need IS NULL THEN RAISE EXCEPTION 'energy_not_found';END IF;
 IF need ? 'usage' THEN
  IF NOT energy_usage_hold_v2(p_request,need->'usage') THEN RAISE EXCEPTION 'energy_insufficient';END IF;
 ELSE PERFORM energy_reserve_v1(r.request_key,r.kind,(need->>'quantity')::bigint,true);END IF;
 IF p_source='job' THEN
  UPDATE jobs SET state='queued',error_code=NULL,energy_need=NULL,run_after=now(),timeout_at=NULL,max_attempts=greatest(max_attempts,attempt+1)
   WHERE id=p_id AND learner_id=app_current_learner_id() AND state IN('failed','dead_lettered');
  UPDATE document_versions SET status='scanned' WHERE id=(SELECT resource_id FROM jobs WHERE id=p_id AND type='document.parse') AND status='ready';
  UPDATE learning_preparations SET state='waiting',error_code=NULL,lease_until=NULL,updated_at=now()
   WHERE learner_id=app_current_learner_id() AND document_version_id=(SELECT resource_id FROM jobs WHERE id=p_id AND type='document.parse') AND state IN('complete','partial','failed','paused');
  UPDATE course_jobs SET state='queued',error=NULL,error_code=NULL,energy_need=NULL,run_after=now(),lease_token=NULL
   WHERE learner_id=app_current_learner_id() AND input->>'documentVersionId'=(SELECT resource_id::text FROM jobs WHERE id=p_id AND type='document.parse') AND error_code='energy_source_pending';
  SELECT coalesce(jsonb_agg(to_jsonb(j)),'[]'::jsonb) INTO result FROM jobs j WHERE id=p_id AND state='queued';
 ELSE
  EXECUTE format('UPDATE %I SET state=''queued'',error=NULL,error_code=NULL,energy_need=NULL,run_after=now(),lease_token=NULL,lease_until=NULL WHERE id=$1 AND learner_id=$2 AND state=''failed''',t) USING p_id,app_current_learner_id();
  IF p_source='work' THEN
   UPDATE course_note_sections SET state='queued',error=NULL WHERE id=(SELECT section_id FROM course_work_items WHERE id=p_id);
   UPDATE course_sessions SET state=CASE WHEN state='partial' THEN 'finishing' ELSE state END,revision=revision+1 WHERE id=(SELECT session_id FROM course_work_items WHERE id=p_id);
   UPDATE course_work_items SET state='queued',run_after=now() WHERE session_id=(SELECT session_id FROM course_work_items WHERE id=p_id) AND kind='finalize' AND state='complete';
  END IF;
  result:='[]'::jsonb;
 END IF;
 UPDATE energy_requests SET required_quantity=NULL WHERE id=p_request;
 RETURN result;
END $$;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_work_allow_v1(text,uuid,bigint)','EXECUTE') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION energy_work_allow_before_notes_v1(text,uuid,bigint) FROM %I',r.rolname);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION energy_work_budget_v1(text,uuid),energy_resume_work_v1(uuid,text,uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_artifacts','INSERT') LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON course_note_chapters TO %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_v1(integer)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION energy_work_budget_v1(text,uuid),energy_resume_work_v1(uuid,text,uuid) TO %I',r.rolname);
 END LOOP;
END $$;

-- Both export and account-data deletion include the new private relationship records.
ALTER FUNCTION snapshot_learning_data_v1(uuid) RENAME TO snapshot_learning_data_before_chapters_v1;
CREATE FUNCTION snapshot_learning_data_v1(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;c jsonb;courses jsonb:='[]';records jsonb;rows jsonb;owner_id uuid;BEGIN
 SELECT learner_id INTO STRICT owner_id FROM learning_data_operations WHERE id=p_id;
 result:=snapshot_learning_data_before_chapters_v1(p_id);
 FOR c IN SELECT value FROM jsonb_array_elements(result->'courses') LOOP
  SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO rows FROM course_note_chapters r WHERE workspace_id=(c->>'id')::uuid AND learner_id=owner_id;
  records:=coalesce(c->'records','{}')||jsonb_build_object('course_note_chapters',rows);
  courses:=courses||jsonb_build_array(c||jsonb_build_object('records',records));
 END LOOP;RETURN result||jsonb_build_object('courses',courses);
END $$;
REVOKE ALL ON FUNCTION snapshot_learning_data_v1(uuid) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'snapshot_learning_data_before_chapters_v1(uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION snapshot_learning_data_v1(uuid) TO %I',r.rolname);
 END LOOP;
END $$;
