-- Admission is coupled to persisted state, never to a Redis ticket or process.
CREATE TABLE capacity_policy(id boolean PRIMARY KEY DEFAULT true CHECK(id),site_limit integer NOT NULL CHECK(site_limit>0),user_limit integer NOT NULL CHECK(user_limit>0));
INSERT INTO capacity_policy VALUES(true,100,2);
CREATE TABLE capacity_flows(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,learner_id uuid REFERENCES learners(id),flow_key text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),released_at timestamptz,UNIQUE(workspace_id,flow_key));
CREATE INDEX capacity_active_flows ON capacity_flows(learner_id) WHERE released_at IS NULL;
CREATE TABLE capacity_members(kind text NOT NULL,entity_id uuid NOT NULL,flow_id uuid NOT NULL REFERENCES capacity_flows(id) ON DELETE CASCADE,active boolean NOT NULL,expires_at timestamptz,PRIMARY KEY(kind,entity_id));
CREATE INDEX capacity_members_flow ON capacity_members(flow_id) WHERE active;
CREATE TABLE capacity_attempts(job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,attempt integer NOT NULL,queued_at timestamptz NOT NULL,started_at timestamptz NOT NULL,finished_at timestamptz,outcome text,error_code text,PRIMARY KEY(job_id,attempt));
CREATE INDEX capacity_attempts_started ON capacity_attempts(started_at);
CREATE TABLE capacity_job_waits(job_id uuid PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,queued_at timestamptz NOT NULL);
REVOKE ALL ON capacity_policy,capacity_flows,capacity_members,capacity_attempts,capacity_job_waits FROM PUBLIC;

CREATE FUNCTION capacity_track_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE k text; owner_id uuid; w uuid; f uuid; is_active boolean; expiry timestamptz; policy capacity_policy%ROWTYPE; doc uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(815101);
 -- Expiring unfinished uploads cannot permanently consume a user's slots.
 UPDATE capacity_members SET active=false WHERE active AND expires_at<=now();
 UPDATE capacity_flows c SET released_at=now() WHERE released_at IS NULL AND NOT EXISTS(SELECT 1 FROM capacity_members m WHERE m.flow_id=c.id AND m.active);
 w:=NEW.workspace_id;
 IF TG_TABLE_NAME='document_versions' THEN
  k:='document:'||NEW.id; owner_id:=app_current_learner_id();
  is_active:=NEW.status::text NOT IN('ready','failed');
  IF NEW.status::text='uploading' THEN expiry:=NEW.created_at+interval '1 hour'; END IF;
 ELSIF TG_TABLE_NAME='learning_preparations' THEN
  k:=CASE WHEN NEW.request_key='initial' THEN 'document:'||NEW.document_version_id ELSE 'preparation:'||NEW.id END;
  owner_id:=NEW.learner_id;is_active:=NEW.state IN('waiting','running');
 ELSE
  owner_id:=NEW.learner_id;is_active:=NEW.state::text IN('queued','running','cancel_requested');
  SELECT m.flow_id INTO f FROM capacity_members m WHERE m.kind=TG_TABLE_NAME AND m.entity_id=NEW.id;
  IF f IS NULL THEN
   IF NEW.type::text='file.scan' THEN SELECT document_version_id INTO doc FROM source_assets WHERE id=NEW.resource_id;
   ELSIF NEW.type::text IN('document.parse','question.generate','question.answer') THEN doc:=NEW.resource_id; END IF;
   IF doc IS NOT NULL THEN
    SELECT m.flow_id INTO f FROM learning_preparations p JOIN capacity_members m ON m.kind='learning_preparations' AND m.entity_id=p.id WHERE p.workspace_id=w AND p.document_version_id=doc AND p.state IN('waiting','running') ORDER BY p.round_number DESC LIMIT 1;
    k:='document:'||doc;
   ELSE k:='job:'||NEW.id; END IF;
  END IF;
 END IF;
 IF f IS NULL THEN SELECT id INTO f FROM capacity_flows WHERE workspace_id=w AND flow_key=k; END IF;
 IF is_active AND (f IS NULL OR EXISTS(SELECT 1 FROM capacity_flows WHERE id=f AND released_at IS NOT NULL)) THEN
  SELECT * INTO policy FROM capacity_policy WHERE id;
  IF (SELECT count(*) FROM capacity_flows WHERE released_at IS NULL AND learner_id=owner_id)>=policy.user_limit THEN RAISE EXCEPTION 'capacity_user_full'; END IF;
  IF (SELECT count(*) FROM capacity_flows WHERE released_at IS NULL)>=policy.site_limit THEN RAISE EXCEPTION 'capacity_site_full'; END IF;
 END IF;
 IF f IS NULL THEN
  INSERT INTO capacity_flows(workspace_id,learner_id,flow_key,released_at) VALUES(w,owner_id,k,CASE WHEN is_active THEN NULL ELSE now() END) RETURNING id INTO f;
 ELSIF is_active THEN UPDATE capacity_flows SET released_at=NULL WHERE id=f; END IF;
 INSERT INTO capacity_members(kind,entity_id,flow_id,active,expires_at) VALUES(TG_TABLE_NAME,NEW.id,f,is_active,expiry) ON CONFLICT(kind,entity_id) DO UPDATE SET active=excluded.active,expires_at=excluded.expires_at;
 UPDATE capacity_flows c SET released_at=now() WHERE id=f AND released_at IS NULL AND NOT EXISTS(SELECT 1 FROM capacity_members m WHERE m.flow_id=c.id AND m.active);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION capacity_track_v1() FROM PUBLIC;
CREATE TRIGGER capacity_document AFTER INSERT OR UPDATE OF status ON document_versions FOR EACH ROW EXECUTE FUNCTION capacity_track_v1();
CREATE TRIGGER capacity_preparation AFTER INSERT OR UPDATE OF state ON learning_preparations FOR EACH ROW EXECUTE FUNCTION capacity_track_v1();
CREATE TRIGGER capacity_job AFTER INSERT OR UPDATE OF state ON jobs FOR EACH ROW EXECUTE FUNCTION capacity_track_v1();

CREATE FUNCTION capacity_attempt_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE queued timestamptz;
BEGIN
 IF TG_OP='INSERT' THEN INSERT INTO capacity_job_waits VALUES(NEW.id,NEW.requested_at) ON CONFLICT DO NOTHING; RETURN NEW; END IF;
 IF NEW.state::text='running' AND (OLD.state::text<>'running' OR NEW.attempt<>OLD.attempt) THEN
  IF OLD.state::text='running' THEN UPDATE capacity_attempts SET finished_at=now(),outcome='lease_expired' WHERE job_id=NEW.id AND finished_at IS NULL; END IF;
  SELECT queued_at INTO queued FROM capacity_job_waits WHERE job_id=NEW.id;
  INSERT INTO capacity_attempts VALUES(NEW.id,NEW.attempt,coalesce(queued,NEW.requested_at),now(),NULL,NULL,NULL) ON CONFLICT DO NOTHING;
 END IF;
 IF OLD.state::text='running' AND NEW.state::text<>'running' THEN UPDATE capacity_attempts SET finished_at=now(),outcome=CASE WHEN NEW.state::text='queued' THEN 'retry' ELSE NEW.state::text END,error_code=NEW.error_code WHERE job_id=NEW.id AND attempt=OLD.attempt AND finished_at IS NULL; END IF;
 IF NEW.state::text='queued' AND OLD.state::text<>'queued' THEN INSERT INTO capacity_job_waits VALUES(NEW.id,now()) ON CONFLICT(job_id) DO UPDATE SET queued_at=excluded.queued_at; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION capacity_attempt_v1() FROM PUBLIC;
CREATE TRIGGER capacity_attempt AFTER INSERT OR UPDATE OF state,attempt ON jobs FOR EACH ROW EXECUTE FUNCTION capacity_attempt_v1();
