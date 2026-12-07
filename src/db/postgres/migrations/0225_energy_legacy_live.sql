-- Compatibility recording clients share one audio meter per session, never per utterance.
CREATE TABLE energy_live_receipts(
 learner_id uuid NOT NULL REFERENCES learners(id),workspace_id uuid NOT NULL REFERENCES workspaces(id),session_key uuid NOT NULL,sequence integer NOT NULL,
 request_id uuid NOT NULL REFERENCES energy_requests(id),sha256 text NOT NULL,duration_ms integer NOT NULL,
 lease_until timestamptz NOT NULL DEFAULT now()+interval '90 seconds',state text NOT NULL DEFAULT 'running' CHECK(state IN('running','done','failed')),
 PRIMARY KEY(learner_id,session_key,sequence)
);
ALTER TABLE energy_live_receipts ENABLE ROW LEVEL SECURITY;ALTER TABLE energy_live_receipts FORCE ROW LEVEL SECURITY;REVOKE ALL ON energy_live_receipts FROM PUBLIC;
CREATE FUNCTION energy_live_begin_v1(p_session uuid,p_sequence integer,p_hash text,p_duration integer) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE aid uuid;rid uuid;c energy_live_receipts%ROWTYPE;qty bigint;BEGIN
 IF p_sequence NOT BETWEEN 0 AND 7200 OR p_hash!~'^[a-f0-9]{64}$' OR p_duration NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'invalid_energy_request';END IF;
 IF NOT EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=app_current_workspace_id() AND learner_id=app_current_learner_id() AND role IN('owner','editor')) THEN RAISE EXCEPTION 'energy_forbidden';END IF;
 aid:=energy_ensure_v1(app_current_learner_id());PERFORM 1 FROM energy_accounts WHERE id=aid FOR UPDATE;
 SELECT * INTO c FROM energy_live_receipts WHERE learner_id=app_current_learner_id() AND session_key=p_session AND sequence=p_sequence FOR UPDATE;
 IF FOUND THEN
  IF c.sha256<>p_hash OR c.workspace_id<>app_current_workspace_id() THEN RAISE EXCEPTION 'energy_idempotency_conflict';END IF;
  IF c.state='running' AND c.lease_until>now() THEN RAISE EXCEPTION 'energy_request_running';END IF;
 END IF;
 SELECT coalesce(sum(duration_ms),0)+p_duration INTO qty FROM course_live_slices WHERE learner_id=app_current_learner_id() AND workspace_id=app_current_workspace_id() AND session_key=p_session;
 qty:=qty+coalesce((SELECT sum(duration_ms) FROM energy_live_receipts WHERE learner_id=app_current_learner_id() AND session_key=p_session AND sequence<>p_sequence AND state='running' AND lease_until>now()),0);
 rid:=energy_reserve_v1('live:'||p_session::text,'audio',ceil(qty/300000.0)::bigint*300000,true);
 INSERT INTO energy_live_receipts(learner_id,workspace_id,session_key,sequence,request_id,sha256,duration_ms) VALUES(app_current_learner_id(),app_current_workspace_id(),p_session,p_sequence,rid,p_hash,p_duration)
 ON CONFLICT(learner_id,session_key,sequence) DO UPDATE SET state='running',lease_until=now()+interval '90 seconds';
 RETURN rid;
END $$;
CREATE FUNCTION energy_live_finish_v1(p_session uuid,p_sequence integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c energy_live_receipts%ROWTYPE;qty bigint;BEGIN
 SELECT * INTO c FROM energy_live_receipts WHERE learner_id=app_current_learner_id() AND session_key=p_session AND sequence=p_sequence;
 IF NOT FOUND THEN RAISE EXCEPTION 'energy_not_found';END IF;
 PERFORM 1 FROM energy_accounts WHERE id=(SELECT account_id FROM energy_requests WHERE id=c.request_id) FOR UPDATE;
 PERFORM 1 FROM energy_live_receipts WHERE learner_id=c.learner_id AND session_key=p_session AND sequence=p_sequence FOR UPDATE;
 UPDATE energy_live_receipts SET state=CASE WHEN EXISTS(SELECT 1 FROM course_live_slices WHERE learner_id=c.learner_id AND session_key=p_session AND sequence=p_sequence) THEN 'done' ELSE 'failed' END,lease_until=now() WHERE learner_id=c.learner_id AND session_key=p_session AND sequence=p_sequence;
 SELECT coalesce(sum(duration_ms),0) INTO qty FROM course_live_slices WHERE learner_id=c.learner_id AND workspace_id=c.workspace_id AND session_key=p_session AND EXISTS(SELECT 1 FROM course_live_slices WHERE learner_id=c.learner_id AND session_key=p_session AND text_content<>'');
 PERFORM energy_finish_v1(c.request_id,qty,NOT EXISTS(SELECT 1 FROM energy_live_receipts WHERE request_id=c.request_id AND state='running' AND lease_until>now()));
END $$;
REVOKE ALL ON FUNCTION energy_live_begin_v1(uuid,integer,text,integer),energy_live_finish_v1(uuid,integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_v1(integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_live_begin_v1(uuid,integer,text,integer),energy_live_finish_v1(uuid,integer) TO %I',r.rolname);END LOOP;END $$;
ALTER FUNCTION energy_read_v1(integer) RENAME TO energy_read_before_live_v1;
CREATE FUNCTION energy_read_v1(p_page integer DEFAULT 1) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c record;BEGIN
 FOR c IN SELECT session_key,sequence FROM energy_live_receipts WHERE learner_id=app_current_learner_id() AND state='running' AND lease_until<now() LOOP
  -- Expired callers cannot keep an undelivered reserve indefinitely.
  PERFORM energy_live_finish_v1(c.session_key,c.sequence);
 END LOOP;
 RETURN energy_read_before_live_v1(p_page);
END $$;
REVOKE ALL ON FUNCTION energy_read_v1(integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'energy_read_before_live_v1(integer)','EXECUTE') LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION energy_read_v1(integer) TO %I',r.rolname);END LOOP;END $$;
-- A later full upload from the compatibility recorder continues the same audio meter.
DO $$ DECLARE definition text;BEGIN
 definition:=pg_get_functiondef('energy_work_begin_v1(text,uuid)'::regprocedure);
 IF position('policy_source:=CASE p_source' IN definition)=0 THEN RAISE EXCEPTION 'energy_live_source_boundary_not_found';END IF;
 definition:=replace(definition,'policy_source:=CASE p_source',$insert$
 IF p_source='job' AND j.type='document.parse' AND kind='audio' THEN
  SELECT e.request_key,greatest(300000,e.authorized_quantity) INTO key,qty FROM document_versions v JOIN documents d ON d.id=v.document_id JOIN energy_accounts a ON a.learner_id=lid JOIN energy_requests e ON e.account_id=a.id AND e.request_key='live:'||d.idempotency_key
  WHERE v.id=j.resource_id AND d.created_by_learner_id=lid AND d.workspace_id=j.workspace_id;
  qty:=coalesce(qty,300000);
 END IF;
 policy_source:=CASE p_source$insert$);
 EXECUTE definition;
END $$;
