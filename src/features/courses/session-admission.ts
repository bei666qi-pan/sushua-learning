/** Old interrupted classrooms stay recoverable, but no longer occupy an active
 * recording slot indefinitely. Recent uploads and queued work still count. */
export const ACTIVE_COURSE_SESSION_SQL=`s.state IN ('active','finishing') AND (
 s.kind<>'classroom' OR s.updated_at>=now()-interval '4 hours'
 OR EXISTS(SELECT 1 FROM course_recording_chunks c WHERE c.workspace_id=s.workspace_id AND c.learner_id=s.learner_id AND c.session_key=s.id AND c.created_at>=now()-interval '4 hours')
 OR EXISTS(SELECT 1 FROM course_work_items i WHERE i.session_id=s.id AND i.learner_id=s.learner_id AND i.state IN ('queued','running'))
)`;
