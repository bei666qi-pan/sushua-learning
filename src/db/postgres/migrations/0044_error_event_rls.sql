DROP POLICY error_events_learner_select ON error_events;

CREATE POLICY error_events_learner_select ON error_events
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM responses r
      JOIN attempts a
        ON a.id = r.attempt_id
       AND a.workspace_id = r.workspace_id
      WHERE r.id = error_events.response_id
        AND r.workspace_id = error_events.workspace_id
        AND a.learner_id = app_current_learner_id()
    )
  );
