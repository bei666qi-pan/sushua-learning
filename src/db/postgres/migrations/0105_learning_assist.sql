ALTER TYPE job_type ADD VALUE IF NOT EXISTS 'learning.assist';
CREATE TABLE learning_assists (
 job_id uuid PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL REFERENCES learners(id), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 question_version_id uuid NOT NULL REFERENCES question_versions(id), attempt_id uuid NOT NULL REFERENCES attempts(id),
 mode text NOT NULL CHECK(mode IN ('hint','explain','clarify','example','drill','check')),
 request jsonb NOT NULL, context_hash text NOT NULL, output jsonb,
 invocations jsonb NOT NULL DEFAULT '[]', selected_answer text, answered_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_assists_scope ON learning_assists(learner_id,attempt_id,question_version_id,created_at DESC);
ALTER TABLE learning_assists ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_assists FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_assists_self ON learning_assists USING(learner_id=app_current_learner_id() AND EXISTS(
 SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=learning_assists.workspace_id AND m.learner_id=app_current_learner_id() AND m.role IN ('owner','editor') AND w.deleted_at IS NULL
)) WITH CHECK(learner_id=app_current_learner_id() AND EXISTS(
 SELECT 1 FROM attempts a WHERE a.id=learning_assists.attempt_id AND a.workspace_id=learning_assists.workspace_id AND a.learner_id=app_current_learner_id()
));

ALTER FUNCTION admin_operations_v1(integer) RENAME TO admin_operations_base_v1;
CREATE FUNCTION admin_operations_v1(p_days integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE report jsonb; details jsonb;
BEGIN
 report:=admin_operations_base_v1(p_days);
 SELECT coalesce(jsonb_agg(to_jsonb(s)),'[]'::jsonb) INTO details FROM (
  SELECT l.mode,count(*) AS total,
   count(*) FILTER(WHERE j.state='succeeded') AS succeeded,
   count(*) FILTER(WHERE j.state IN ('failed','dead_lettered')) AS failed,
   count(*) FILTER(WHERE j.state IN ('queued','running','cancel_requested')) AS pending,
   count(*) FILTER(WHERE j.state='cancelled') AS cancelled,
   count(l.answered_at) AS answered,
   avg(extract(epoch FROM j.updated_at-j.requested_at)) FILTER(WHERE j.state='succeeded') AS "averageCompletedSeconds"
  FROM learning_assists l JOIN jobs j ON j.id=l.job_id WHERE j.requested_at>=(report->>'from')::timestamptz AND j.requested_at<=(report->>'asOf')::timestamptz GROUP BY l.mode ORDER BY l.mode
 ) s;
 RETURN report||jsonb_build_object('tutoring',details);
END; $$;
REVOKE ALL ON FUNCTION admin_operations_v1(integer) FROM PUBLIC;
