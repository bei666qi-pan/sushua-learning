-- Link manifests are separate from runnable jobs: a 149-part course does not consume 149 worker slots.
CREATE TABLE course_link_snapshots (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 directory jsonb NOT NULL CHECK(octet_length(directory::text)<1000000),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE course_link_batches (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 request_key text NOT NULL,input_hash text NOT NULL,title text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,learner_id,request_key)
);
CREATE TABLE course_link_episodes (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES workspaces(id),learner_id uuid NOT NULL REFERENCES learners(id),
 batch_id uuid NOT NULL REFERENCES course_link_batches(id) ON DELETE CASCADE,bvid text NOT NULL,cid text NOT NULL,
 page integer NOT NULL CHECK(page>0),title text NOT NULL,duration double precision NOT NULL CHECK(duration>0),url text NOT NULL,
 stage text NOT NULL DEFAULT 'waiting' CHECK(stage IN ('waiting','queued','subtitles','transcribing','parsing','notes','complete','failed','cancelled')),
 job_id uuid,document_version_id uuid,note_id uuid,checkpoint jsonb NOT NULL DEFAULT '{}',error text,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,bvid,cid),CHECK(octet_length(checkpoint::text)<4000000)
);
CREATE INDEX course_link_episode_pending ON course_link_episodes(stage,created_at,page);
DO $$ DECLARE t text; r record; BEGIN
 FOREACH t IN ARRAY ARRAY['course_link_snapshots','course_link_batches','course_link_episodes'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY course_private ON %I FOR ALL USING(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=workspace_id AND w.created_by_learner_id=app_current_learner_id() AND w.deleted_at IS NULL))',t);
  EXECUTE format('CREATE POLICY data_read_fence ON %I AS RESTRICTIVE FOR SELECT USING(learning_data_workspace_available(workspace_id,app_current_learner_id()))',t);
  EXECUTE format('CREATE TRIGGER data_write_fence BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION guard_learning_data_write()',t);
  FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'course_jobs','SELECT') LOOP
   EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO %I',t,r.rolname);
  END LOOP;
 END LOOP;
END $$;
CREATE FUNCTION dispatch_course_links_v1() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE pending record; n integer; active integer; target uuid;
BEGIN
 -- The dispatcher serializes admission, not the work. Match the existing per-learner budget lock.
 IF NOT pg_try_advisory_xact_lock(hashtext('course-link-dispatch')) THEN RETURN; END IF;
 UPDATE course_jobs j SET state='queued',lease_token=NULL,lease_until=NULL,updated_at=now()
 FROM course_link_episodes e WHERE e.job_id=j.id AND j.state='running' AND j.lease_until<now()
 AND e.stage NOT IN ('cancelled','complete','failed') AND learning_data_workspace_available(e.workspace_id,e.learner_id);
 UPDATE course_link_episodes e SET stage=j.state,error=j.error,updated_at=now() FROM course_jobs j
 WHERE e.job_id=j.id AND j.state IN ('failed','cancelled') AND e.stage NOT IN ('complete','failed','cancelled')
 AND learning_data_workspace_available(e.workspace_id,e.learner_id);
 FOR pending IN SELECT x.* FROM course_link_episodes x JOIN workspaces w ON w.id=x.workspace_id
 WHERE x.stage='waiting' AND w.deleted_at IS NULL AND learning_data_workspace_available(x.workspace_id,x.learner_id)
 AND EXISTS(SELECT 1 FROM learner_feature_consents c WHERE c.learner_id=x.learner_id AND c.feature='site_ai' AND c.revoked_at IS NULL)
 ORDER BY x.created_at,x.page LIMIT 1000 LOOP
  PERFORM pg_advisory_xact_lock(hashtext('course-budget:'||pending.learner_id::text));
  SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now())),count(*) FILTER(WHERE state IN ('queued','running')) INTO n,active FROM course_jobs WHERE learner_id=pending.learner_id;
  IF n>=30 OR active>=3 THEN CONTINUE; END IF;
  target:=coalesce(pending.job_id,pending.id);
  INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key)
   VALUES(target,pending.workspace_id,pending.learner_id,'link',jsonb_build_object('episodeId',pending.id),'episode:'||pending.id::text,'link-episode:'||pending.id::text)
   ON CONFLICT(id) DO UPDATE SET state='queued',error=NULL,lease_token=NULL,lease_until=NULL;
  UPDATE course_link_episodes SET job_id=target,stage='queued',error=NULL,updated_at=now() WHERE id=pending.id AND stage='waiting';
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION dispatch_course_links_v1() FROM PUBLIC;
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'claim_course_job_v1()','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION dispatch_course_links_v1() TO %I',r.rolname);
 END LOOP;
END $$;
-- Preserve time ranges for internally generated text transcripts as well as media.
CREATE OR REPLACE FUNCTION index_audio_document_ir_v1(p_job_id uuid,p_expected_attempt integer,p_ir_sha256 text,p_payload jsonb,p_indexed_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; j jobs%ROWTYPE; item jsonb; affected integer;
BEGIN
 result:=index_document_ir_v1(p_job_id,p_expected_attempt,p_ir_sha256,p_payload,p_indexed_at);
 SELECT * INTO j FROM jobs WHERE id=p_job_id;
 IF NOT EXISTS(SELECT 1 FROM document_versions dv JOIN documents d ON d.id=dv.document_id AND d.workspace_id=dv.workspace_id WHERE dv.id=j.resource_id AND dv.workspace_id=j.workspace_id AND (d.mime_type LIKE 'audio/%' OR d.mime_type='video/mp4' OR d.mime_type='text/plain')) THEN RAISE EXCEPTION 'invalid_audio_ir_target'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'blocks') LOOP
  IF jsonb_typeof(item->'sourceTimeRangeMs') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_audio_time_range'; END IF;
  IF jsonb_array_length(item->'sourceTimeRangeMs')<>2 OR (item->'sourceTimeRangeMs'->>0)!~'^[0-9]+$' OR (item->'sourceTimeRangeMs'->>1)!~'^[0-9]+$' THEN RAISE EXCEPTION 'invalid_audio_time_range'; END IF;
  IF NOT(result->>'replayed')::boolean THEN
   UPDATE blocks SET source_start_ms=(item->'sourceTimeRangeMs'->>0)::integer,source_end_ms=(item->'sourceTimeRangeMs'->>1)::integer WHERE id=(item->>'id')::uuid AND workspace_id=j.workspace_id AND document_version_id=j.resource_id;
   GET DIAGNOSTICS affected=ROW_COUNT; IF affected<>1 THEN RAISE EXCEPTION 'invalid_audio_time_target'; END IF;
  END IF;
 END LOOP; RETURN result;
END $$;
-- Erasure of a learner's jobs also removes manifests/checkpoints; running work is already fenced.
CREATE FUNCTION delete_course_link_data_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 DELETE FROM course_link_episodes WHERE job_id=OLD.id;
 IF EXISTS(SELECT 1 FROM learning_data_erased_courses WHERE workspace_id=OLD.workspace_id AND learner_id=OLD.learner_id) THEN
  DELETE FROM course_link_episodes WHERE workspace_id=OLD.workspace_id AND learner_id=OLD.learner_id;
  DELETE FROM course_link_batches WHERE workspace_id=OLD.workspace_id AND learner_id=OLD.learner_id;
  DELETE FROM course_link_snapshots WHERE workspace_id=OLD.workspace_id AND learner_id=OLD.learner_id;
 END IF; RETURN OLD;
END $$;
CREATE TRIGGER course_link_data_erasure AFTER DELETE ON course_jobs FOR EACH ROW EXECUTE FUNCTION delete_course_link_data_v1();
