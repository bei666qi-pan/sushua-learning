-- Recording objects may retain a former guest ID after ownership changes. Keep
-- their exact keys in a durable cleanup journal; never sweep another owner prefix.
CREATE TABLE learning_data_recording_cleanup (
 operation_id uuid NOT NULL REFERENCES learning_data_operations(id) ON DELETE CASCADE,
 object_key text NOT NULL,
 completed_at timestamptz,
 PRIMARY KEY(operation_id,object_key)
);
ALTER TABLE learning_data_recording_cleanup ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_data_recording_cleanup FORCE ROW LEVEL SECURITY;
REVOKE ALL ON learning_data_recording_cleanup FROM PUBLIC;

ALTER FUNCTION request_learning_data_v1(uuid,jsonb) RENAME TO request_learning_data_before_recording_cleanup_v1;
CREATE FUNCTION request_learning_data_v1(p_id uuid,p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; op learning_data_operations%ROWTYPE; already_exists boolean; item record;
BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 SELECT EXISTS(SELECT 1 FROM learning_data_operations WHERE id=p_id) INTO already_exists;
 result:=request_learning_data_before_recording_cleanup_v1(p_id,p_input);
 IF already_exists THEN RETURN result; END IF;
 SELECT * INTO STRICT op FROM learning_data_operations WHERE id=p_id;
 IF op.kind<>'delete' THEN RETURN result; END IF;
 PERFORM 1 FROM workspaces WHERE id IN (
  SELECT workspace_id FROM course_recording_chunks WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids)) AND NOT(workspace_id=ANY(op.purge_ids))
  UNION SELECT workspace_id FROM course_session_slices WHERE learner_id=op.learner_id AND (op.scope='all' OR workspace_id=ANY(op.course_ids)) AND NOT(workspace_id=ANY(op.purge_ids))
 ) ORDER BY id FOR UPDATE;
 -- The legacy owner-prefix sweep must never remove another learner's object.
 IF EXISTS(SELECT 1 FROM unnest(op.cleanup_prefixes) prefix JOIN (
  SELECT learner_id,object_key FROM course_recording_chunks
  UNION ALL SELECT learner_id,object_key FROM course_session_slices WHERE object_key IS NOT NULL
 ) x ON x.object_key LIKE prefix||'%' WHERE prefix LIKE 'course-recordings/%' AND x.learner_id<>op.learner_id)
 THEN RAISE EXCEPTION 'shared_recording_prefix_in_use'; END IF;
 -- Ensure malformed paths cannot be silently omitted from a successful erasure.
 IF EXISTS(SELECT 1 FROM (
  SELECT workspace_id,learner_id,object_key FROM course_recording_chunks
  UNION ALL SELECT workspace_id,learner_id,object_key FROM course_session_slices WHERE object_key IS NOT NULL
 ) x WHERE x.learner_id=op.learner_id AND (op.scope='all' OR x.workspace_id=ANY(op.course_ids))
  AND NOT(x.workspace_id=ANY(op.purge_ids)) AND x.object_key NOT LIKE 'course-recordings/'||x.workspace_id::text||'/%')
 THEN RAISE EXCEPTION 'invalid_recording_storage_key'; END IF;
 -- Serialize keys with future references before deciding whether they are shared.
 FOR item IN SELECT DISTINCT x.object_key FROM (
  SELECT workspace_id,learner_id,object_key FROM course_recording_chunks
  UNION ALL SELECT workspace_id,learner_id,object_key FROM course_session_slices WHERE object_key IS NOT NULL
 ) x WHERE x.learner_id=op.learner_id AND (op.scope='all' OR x.workspace_id=ANY(op.course_ids))
  AND NOT(x.workspace_id=ANY(op.purge_ids)) AND split_part(x.object_key,'/',3)<>op.learner_id::text
  ORDER BY x.object_key LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('recording-key:'||item.object_key,0));
 END LOOP;
 -- Exact keys only for a retained shared course. Whole-course purges already
 -- sweep the entire workspace. A key still used by another learner must remain.
 INSERT INTO learning_data_recording_cleanup(operation_id,object_key)
 SELECT DISTINCT p_id,x.object_key FROM (
  SELECT workspace_id,learner_id,object_key FROM course_recording_chunks
  UNION ALL SELECT workspace_id,learner_id,object_key FROM course_session_slices WHERE object_key IS NOT NULL
 ) x
 WHERE x.learner_id=op.learner_id AND (op.scope='all' OR x.workspace_id=ANY(op.course_ids))
  AND NOT (x.workspace_id=ANY(op.purge_ids))
  AND x.object_key LIKE 'course-recordings/'||x.workspace_id::text||'/%'
  AND split_part(x.object_key,'/',3)<>op.learner_id::text
  AND NOT EXISTS(SELECT 1 FROM course_recording_chunks c WHERE c.object_key=x.object_key AND c.learner_id<>op.learner_id)
  AND NOT EXISTS(SELECT 1 FROM course_session_slices s WHERE s.object_key=x.object_key AND s.learner_id<>op.learner_id)
 ON CONFLICT DO NOTHING;
 IF EXISTS(SELECT 1 FROM learning_data_recording_cleanup WHERE operation_id=p_id) THEN
  UPDATE learning_data_operations SET storage_settle_at=greatest(coalesce(storage_settle_at,now()),now()+interval '6 minutes') WHERE id=p_id;
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION recording_cleanup_batch_v1(p_id uuid,p_token uuid) RETURNS TABLE(object_key text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM learning_data_operations WHERE id=p_id AND kind='delete' AND state='running' AND lease_token=p_token AND lease_until>now()) THEN
  RAISE EXCEPTION 'lease_lost';
 END IF;
 RETURN QUERY SELECT c.object_key FROM learning_data_recording_cleanup c WHERE c.operation_id=p_id AND c.completed_at IS NULL ORDER BY c.object_key LIMIT 500;
END $$;
CREATE FUNCTION finish_recording_cleanup_batch_v1(p_id uuid,p_token uuid,p_keys text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF cardinality(p_keys)>500 OR NOT EXISTS(SELECT 1 FROM learning_data_operations WHERE id=p_id AND kind='delete' AND state='running' AND lease_token=p_token AND lease_until>now()) THEN
  RAISE EXCEPTION 'lease_lost';
 END IF;
 UPDATE learning_data_recording_cleanup SET completed_at=now() WHERE operation_id=p_id AND object_key=ANY(p_keys) AND completed_at IS NULL;
END $$;
ALTER FUNCTION finish_learning_delete_v1(uuid) RENAME TO finish_learning_delete_before_recording_cleanup_v1;
CREATE FUNCTION finish_learning_delete_v1(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM learning_data_recording_cleanup WHERE operation_id=p_id AND completed_at IS NULL) THEN RAISE EXCEPTION 'recording_cleanup_pending'; END IF;
 PERFORM finish_learning_delete_before_recording_cleanup_v1(p_id);
END $$;
CREATE FUNCTION prevent_incomplete_recording_deletion_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.kind='delete' AND NEW.state='complete' AND EXISTS(SELECT 1 FROM learning_data_recording_cleanup WHERE operation_id=NEW.id AND completed_at IS NULL) THEN
  RAISE EXCEPTION 'recording_cleanup_pending';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pending_recording_cleanup BEFORE UPDATE OF state ON learning_data_operations FOR EACH ROW EXECUTE FUNCTION prevent_incomplete_recording_deletion_v1();
REVOKE ALL ON FUNCTION request_learning_data_v1(uuid,jsonb),recording_cleanup_batch_v1(uuid,uuid),finish_recording_cleanup_batch_v1(uuid,uuid,text[]),finish_learning_delete_v1(uuid),prevent_incomplete_recording_deletion_v1() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'request_learning_data_before_recording_cleanup_v1(uuid,jsonb)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION request_learning_data_v1(uuid,jsonb) TO %I',r.rolname);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION request_learning_data_before_recording_cleanup_v1(uuid,jsonb) FROM %I',r.rolname);
 END LOOP;
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'finish_learning_delete_before_recording_cleanup_v1(uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION finish_learning_delete_v1(uuid),recording_cleanup_batch_v1(uuid,uuid),finish_recording_cleanup_batch_v1(uuid,uuid,text[]) TO %I',r.rolname);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION finish_learning_delete_before_recording_cleanup_v1(uuid) FROM %I',r.rolname);
 END LOOP;
END $$;

-- Do not create new references to an object while its erasure is pending.
CREATE FUNCTION guard_recording_cleanup_reference_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.object_key IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('recording-key:'||NEW.object_key,0));
 IF EXISTS(SELECT 1 FROM learning_data_recording_cleanup c JOIN learning_data_operations o ON o.id=c.operation_id
  WHERE c.object_key=NEW.object_key AND o.state<>'complete') OR EXISTS(
  SELECT 1 FROM learning_data_operations o CROSS JOIN LATERAL unnest(o.cleanup_prefixes) p
  WHERE o.kind='delete' AND o.state IN ('queued','running','failed') AND p LIKE 'course-recordings/%' AND NEW.object_key LIKE p||'%'
 ) THEN RAISE EXCEPTION 'recording_cleanup_pending'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_recording_cleanup_reference_v1() FROM PUBLIC;
CREATE TRIGGER recording_cleanup_reference BEFORE INSERT OR UPDATE OF object_key,learner_id ON course_recording_chunks FOR EACH ROW EXECUTE FUNCTION guard_recording_cleanup_reference_v1();
CREATE TRIGGER recording_cleanup_reference BEFORE INSERT OR UPDATE OF object_key,learner_id ON course_session_slices FOR EACH ROW EXECUTE FUNCTION guard_recording_cleanup_reference_v1();
