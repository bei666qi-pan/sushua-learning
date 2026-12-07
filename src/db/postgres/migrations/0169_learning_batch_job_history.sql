-- learning_batches.job_id points at the current attempt. Keep an immutable link
-- to every durable job so cumulative preparation limits survive a refill/retry.
CREATE TABLE learning_batch_jobs (
 workspace_id uuid NOT NULL,
 preparation_id uuid NOT NULL,
 batch_ordinal integer NOT NULL,
 job_id uuid PRIMARY KEY REFERENCES jobs(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,preparation_id) REFERENCES learning_preparations(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX learning_batch_jobs_preparation_idx ON learning_batch_jobs(preparation_id,batch_ordinal,created_at);
ALTER TABLE learning_batch_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_batch_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_batch_jobs_member_read ON learning_batch_jobs FOR SELECT USING (
 EXISTS(SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
  WHERE m.workspace_id=learning_batch_jobs.workspace_id AND m.learner_id=app_current_learner_id() AND w.deleted_at IS NULL)
);

CREATE FUNCTION record_learning_batch_job_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.job_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.job_id IS DISTINCT FROM OLD.job_id) THEN
  INSERT INTO learning_batch_jobs(workspace_id,preparation_id,batch_ordinal,job_id)
  SELECT NEW.workspace_id,NEW.preparation_id,NEW.ordinal,NEW.job_id
  FROM jobs j WHERE j.id=NEW.job_id AND j.workspace_id=NEW.workspace_id
  ON CONFLICT(job_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION record_learning_batch_job_v1() FROM PUBLIC;
CREATE TRIGGER learning_batch_job_history
AFTER INSERT OR UPDATE OF job_id ON learning_batches
FOR EACH ROW EXECUTE FUNCTION record_learning_batch_job_v1();

INSERT INTO learning_batch_jobs(workspace_id,preparation_id,batch_ordinal,job_id,created_at)
SELECT b.workspace_id,b.preparation_id,b.ordinal,b.job_id,j.requested_at
FROM learning_batches b JOIN jobs j ON j.id=b.job_id
WHERE b.job_id IS NOT NULL
ON CONFLICT(job_id) DO NOTHING;

-- Recover earlier material retries whose current pointer was replaced. Their
-- stable key contains the preparation and ordinal assigned by the scheduler.
INSERT INTO learning_batch_jobs(workspace_id,preparation_id,batch_ordinal,job_id,created_at)
SELECT p.workspace_id,p.id,b.ordinal,j.id,j.requested_at
FROM learning_preparations p
JOIN jobs j ON j.workspace_id=p.workspace_id
 AND j.idempotency_key ~ ('^learning:'||p.id::text||':[0-9]+(:[0-9]+)?$')
JOIN learning_batches b ON b.preparation_id=p.id
 AND b.ordinal=split_part(j.idempotency_key,':',3)::integer
WHERE p.plan_snapshot IS NOT NULL
ON CONFLICT(job_id) DO NOTHING;

CREATE OR REPLACE FUNCTION reserve_model_budget_v2(p_job uuid,p_attempt integer,p_id uuid,p_provider text,p_model text,p_task text,p_input_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p learning_preparations%ROWTYPE; reserved uuid; tokens bigint; cost numeric; attempts integer;
BEGIN
 PERFORM 1 FROM jobs WHERE id=p_job FOR UPDATE;
 SELECT lp.* INTO p FROM learning_batch_jobs h JOIN learning_preparations lp ON lp.id=h.preparation_id WHERE h.job_id=p_job FOR UPDATE OF lp;
 reserved:=reserve_model_budget_before_preparation_v2(p_job,p_attempt,p_id,p_provider,p_model,p_task,p_input_hash);
 IF reserved IS NULL OR p.plan_snapshot IS NULL THEN RETURN reserved; END IF;
 SELECT coalesce(sum(CASE WHEN r.state='settled' THEN (r.receipt->'usage'->>'inputTokens')::bigint+(r.receipt->'usage'->>'outputTokens')::bigint ELSE r.max_input_tokens::bigint+r.max_output_tokens END),0),coalesce(sum(coalesce(r.actual_cost,r.reserved_cost)),0)
 INTO tokens,cost FROM ai_budget_reservations r JOIN learning_batch_jobs h ON h.job_id=r.job_id WHERE h.preparation_id=p.id AND r.state<>'released';
 SELECT coalesce(sum(requested_count),0) INTO attempts FROM (
  SELECT DISTINCT q.job_id,q.requested_count
  FROM question_generation_requests q
  JOIN learning_batch_jobs h ON h.job_id=q.job_id
  WHERE h.preparation_id=p.id
    AND EXISTS(SELECT 1 FROM ai_budget_reservations r WHERE r.job_id=q.job_id AND r.task_type='question.generate' AND r.state<>'released')
 ) frozen_requests;
 IF tokens>(p.plan_snapshot->>'maxTokens')::bigint OR cost>(p.plan_snapshot->>'maxCostFen')::numeric/100 OR attempts>(p.plan_snapshot->>'maxAttempts')::integer THEN RAISE EXCEPTION 'preparation_budget_exceeded' USING ERRCODE='P2001'; END IF;
 RETURN reserved;
EXCEPTION WHEN SQLSTATE 'P2001' THEN RETURN NULL;
END $$;

DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_table_privilege(rolname,'learning_batches','SELECT') LOOP
  EXECUTE format('GRANT SELECT ON learning_batch_jobs TO %I',r.rolname);
 END LOOP;
END $$;
