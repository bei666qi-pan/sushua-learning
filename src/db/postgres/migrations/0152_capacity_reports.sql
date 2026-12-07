-- Adopt existing accepted work without rejecting it during rollout.
INSERT INTO capacity_flows(workspace_id,learner_id,flow_key)
 SELECT d.workspace_id,coalesce((SELECT learner_id FROM learning_preparations p WHERE p.document_version_id=d.id LIMIT 1),(SELECT created_by_learner_id FROM workspaces WHERE id=d.workspace_id)),'document:'||d.id
 FROM document_versions d WHERE status::text NOT IN('ready','failed') ON CONFLICT DO NOTHING;
INSERT INTO capacity_members(kind,entity_id,flow_id,active,expires_at)
 SELECT 'document_versions',d.id,f.id,true,CASE WHEN d.status::text='uploading' THEN d.created_at+interval '1 hour' END FROM document_versions d JOIN capacity_flows f ON f.workspace_id=d.workspace_id AND f.flow_key='document:'||d.id WHERE d.status::text NOT IN('ready','failed') ON CONFLICT DO NOTHING;
INSERT INTO capacity_flows(workspace_id,learner_id,flow_key)
 SELECT workspace_id,learner_id,CASE WHEN request_key='initial' THEN 'document:'||document_version_id ELSE 'preparation:'||id END FROM learning_preparations WHERE state IN('waiting','running') ON CONFLICT DO NOTHING;
INSERT INTO capacity_members(kind,entity_id,flow_id,active)
 SELECT 'learning_preparations',p.id,f.id,true FROM learning_preparations p JOIN capacity_flows f ON f.workspace_id=p.workspace_id AND f.flow_key=CASE WHEN p.request_key='initial' THEN 'document:'||p.document_version_id ELSE 'preparation:'||p.id END WHERE p.state IN('waiting','running') ON CONFLICT DO NOTHING;
-- Unassociated legacy jobs get a conservative slot of their own.
INSERT INTO capacity_flows(workspace_id,learner_id,flow_key) SELECT workspace_id,learner_id,'job:'||id FROM jobs j WHERE state::text IN('queued','running','cancel_requested') AND NOT EXISTS(SELECT 1 FROM capacity_members m WHERE m.kind='jobs' AND m.entity_id=j.id) ON CONFLICT DO NOTHING;
INSERT INTO capacity_members(kind,entity_id,flow_id,active) SELECT 'jobs',j.id,f.id,true FROM jobs j JOIN capacity_flows f ON f.workspace_id=j.workspace_id AND f.flow_key='job:'||j.id WHERE j.state::text IN('queued','running','cancel_requested') ON CONFLICT DO NOTHING;

CREATE TABLE capacity_samples(at timestamptz NOT NULL,type text NOT NULL,waiting integer NOT NULL,running integer NOT NULL,delayed integer NOT NULL,PRIMARY KEY(at,type));
REVOKE ALL ON capacity_samples FROM PUBLIC;
CREATE FUNCTION sample_capacity_v1() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 INSERT INTO capacity_samples SELECT date_bin(interval '10 seconds',now(),'2000-01-01'::timestamptz),type::text,count(*) FILTER(WHERE state='queued' AND run_after<=now()),count(*) FILTER(WHERE state IN('running','cancel_requested')),count(*) FILTER(WHERE state='queued' AND run_after>now()) FROM jobs GROUP BY type ON CONFLICT DO NOTHING;
 DELETE FROM capacity_samples WHERE at<now()-interval '8 days';
END $$;
REVOKE ALL ON FUNCTION sample_capacity_v1() FROM PUBLIC;

CREATE FUNCTION console_queue_v1(p_window text,p_type text DEFAULT '') RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE since timestamptz; step interval; result jsonb;
BEGIN
 IF p_window NOT IN('1h','24h','7d') OR length(p_type)>80 THEN RAISE EXCEPTION 'invalid_queue_window'; END IF;
 since:=now()-CASE p_window WHEN '1h' THEN interval '1 hour' WHEN '24h' THEN interval '24 hours' ELSE interval '7 days' END;
 step:=CASE p_window WHEN '1h' THEN interval '1 minute' WHEN '24h' THEN interval '15 minutes' ELSE interval '1 hour' END;
 WITH current_jobs AS(SELECT * FROM jobs WHERE p_type='' OR type::text=p_type),
 attempts AS(SELECT a.* FROM capacity_attempts a JOIN jobs j ON j.id=a.job_id WHERE a.started_at>=since AND (p_type='' OR j.type::text=p_type)),
 buckets AS(SELECT generate_series(date_bin(step,since,'2000-01-01'::timestamptz),date_bin(step,now(),'2000-01-01'::timestamptz),step) AS at),
 completions AS(SELECT date_bin(step,finished_at,'2000-01-01'::timestamptz) AS at,count(*) AS n FROM current_jobs WHERE finished_at>=since AND state IN('succeeded','partially_succeeded') GROUP BY 1),
 snapshots AS(SELECT at,sum(waiting) AS waiting,sum(running) AS running,sum(delayed) AS delayed FROM capacity_samples WHERE at>=since AND (p_type='' OR type=p_type) GROUP BY at),
 sampled AS(SELECT date_bin(step,at,'2000-01-01'::timestamptz) AS at,round(avg(waiting),2) AS waiting,round(avg(running),2) AS running,round(avg(delayed),2) AS delayed FROM snapshots GROUP BY 1)
 SELECT jsonb_build_object(
 'window',p_window,'from',since,'asOf',now(),'type',p_type,
 'types',(SELECT coalesce(jsonb_agg(DISTINCT type::text),'[]') FROM jobs),
 'waiting',(SELECT count(*) FROM current_jobs WHERE state='queued' AND run_after<=now()),
 'running',(SELECT count(*) FROM current_jobs WHERE state IN('running','cancel_requested')),
 'delayed',(SELECT count(*) FROM current_jobs WHERE state='queued' AND run_after>now()),
 'oldestWaitSeconds',(SELECT extract(epoch FROM now()-min(requested_at)) FROM current_jobs WHERE state='queued' AND run_after<=now()),
 'samples',(SELECT count(*) FROM attempts),
 'completedSamples',(SELECT count(*) FROM attempts WHERE finished_at IS NOT NULL),
 'waitP50',(SELECT percentile_cont(.5) WITHIN GROUP(ORDER BY extract(epoch FROM started_at-queued_at)) FROM attempts WHERE attempt=1),
 'waitP95',(SELECT percentile_cont(.95) WITHIN GROUP(ORDER BY extract(epoch FROM started_at-queued_at)) FROM attempts WHERE attempt=1),
 'retryWaitP95',(SELECT percentile_cont(.95) WITHIN GROUP(ORDER BY extract(epoch FROM started_at-queued_at)) FROM attempts WHERE attempt>1),
 'executionP50',(SELECT percentile_cont(.5) WITHIN GROUP(ORDER BY extract(epoch FROM finished_at-started_at)) FROM attempts WHERE finished_at IS NOT NULL),
 'executionP95',(SELECT percentile_cont(.95) WITHIN GROUP(ORDER BY extract(epoch FROM finished_at-started_at)) FROM attempts WHERE finished_at IS NOT NULL),
 'failureRate',(SELECT count(*) FILTER(WHERE outcome IN('failed','dead_lettered','retry','lease_expired'))::numeric/nullif(count(*),0) FROM attempts WHERE finished_at IS NOT NULL),
 'recentSamples',(SELECT count(*) FROM attempts WHERE finished_at>=now()-interval '5 minutes'),
 'recentFailureRate',(SELECT count(*) FILTER(WHERE outcome IN('failed','dead_lettered','retry','lease_expired'))::numeric/nullif(count(*),0) FROM attempts WHERE finished_at>=now()-interval '5 minutes'),
 'completedPerMinute',(SELECT count(*) FROM current_jobs WHERE state IN('succeeded','partially_succeeded') AND finished_at>=now()-interval '1 minute'),
 'activeFlows',(SELECT count(*) FROM capacity_flows WHERE released_at IS NULL),
 'siteLimit',(SELECT site_limit FROM capacity_policy WHERE id),
 'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'completed',coalesce(c.n,0),'waiting',s.waiting,'running',s.running,'delayed',s.delayed) ORDER BY b.at) FROM buckets b LEFT JOIN completions c USING(at) LEFT JOIN sampled s USING(at))
 ) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION console_queue_v1(text,text) FROM PUBLIC;
