-- A paused preparation is not consuming execution capacity. Its queued jobs
-- remain durable for an explicit resume, but must not keep the workflow slot.
CREATE OR REPLACE FUNCTION capacity_track_v1() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE k text; owner_id uuid; w uuid; f uuid; is_active boolean; expiry timestamptz; policy capacity_policy%ROWTYPE; doc uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(815101);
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
  -- Once a job belongs to a preparation flow, the preparation lifecycle owns
  -- admission. Durable queued jobs do not make a paused workflow active again.
  IF f IS NOT NULL AND EXISTS(SELECT 1 FROM capacity_members pm WHERE pm.flow_id=f AND pm.kind='learning_preparations') THEN
   is_active:=is_active AND EXISTS(SELECT 1 FROM capacity_members pm JOIN learning_preparations p ON p.id=pm.entity_id WHERE pm.flow_id=f AND pm.kind='learning_preparations' AND p.state IN('waiting','running'));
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
 IF TG_TABLE_NAME='learning_preparations' AND NOT is_active THEN
  UPDATE capacity_members SET active=false WHERE flow_id=f AND kind='jobs' AND active;
 END IF;
 UPDATE capacity_flows c SET released_at=now() WHERE id=f AND released_at IS NULL AND NOT EXISTS(SELECT 1 FROM capacity_members m WHERE m.flow_id=c.id AND m.active);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION capacity_track_v1() FROM PUBLIC;

-- Reconcile workflows that were already paused before this correction landed.
UPDATE capacity_members jm SET active=false
 WHERE jm.kind='jobs' AND jm.active
 AND EXISTS(SELECT 1 FROM capacity_members pm WHERE pm.flow_id=jm.flow_id AND pm.kind='learning_preparations')
 AND NOT EXISTS(SELECT 1 FROM capacity_members pm JOIN learning_preparations p ON p.id=pm.entity_id WHERE pm.flow_id=jm.flow_id AND pm.kind='learning_preparations' AND p.state IN('waiting','running'));
UPDATE capacity_flows f SET released_at=now()
 WHERE f.released_at IS NULL AND NOT EXISTS(SELECT 1 FROM capacity_members m WHERE m.flow_id=f.id AND m.active);
