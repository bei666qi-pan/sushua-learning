/** A read-only capability; the write rechecks it under the recording/session locks. */
export const CLASSROOM_RECOVERY_AVAILABLE_SQL=`s.kind='classroom' AND s.state='active'
 AND s.updated_at<now()-interval '2 minutes'
 AND EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=s.id AND r.final_manifest IS NULL)
 AND EXISTS(SELECT 1 FROM course_session_slices t WHERE t.session_id=s.id AND t.state='ready' AND btrim(t.text_content)<>'')
 AND NOT EXISTS(SELECT 1 FROM course_session_slices t WHERE t.session_id=s.id AND t.state<>'ready')
 AND NOT EXISTS(SELECT 1 FROM course_recording_chunks c WHERE c.session_key=s.id AND c.created_at>=now()-interval '2 minutes')
 AND NOT EXISTS(SELECT 1 FROM course_work_items w WHERE w.session_id=s.id AND w.state IN ('queued','running'))`;

export const CLASSROOM_ORGANIZE_AVAILABLE_SQL=`s.state IN ('complete','partial')
 AND r.final_manifest IS NOT NULL AND r.upload_complete
 AND NOT EXISTS(SELECT 1 FROM course_note_sections n WHERE n.session_id=s.id AND n.note_id IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM course_work_items w WHERE w.session_id=s.id AND w.kind NOT IN ('live_summary','live_questions') AND w.state IN ('queued','running'))
 AND NOT EXISTS(SELECT 1 FROM course_work_items w WHERE w.session_id=s.id AND w.kind='finalize' AND w.input->>'transcribeRecording'='true' AND w.state='complete')
 AND NOT EXISTS(SELECT 1 FROM course_note_drafts d JOIN course_work_items w ON w.id=d.work_item_id WHERE w.session_id=s.id AND d.state='sent')
 AND NOT EXISTS(SELECT 1 FROM course_work_items w WHERE w.session_id=s.id AND (w.checkpoint->'asr'->>'status' IN ('sent','unknown')
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.checkpoint->'recognitions')='array' THEN w.checkpoint->'recognitions' ELSE '[]'::jsonb END) receipt WHERE receipt->>'status' IN ('sent','unknown'))))`;
