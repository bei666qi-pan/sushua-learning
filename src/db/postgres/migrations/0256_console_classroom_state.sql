-- Report only what was submitted: active classrooms are unfinished, not paused.
-- Saved fragments are evidence independent of a frozen complete recording.
CREATE OR REPLACE FUNCTION console_course_session_outcome_v1(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH session AS MATERIALIZED(SELECT id,workspace_id,learner_id,state FROM course_sessions WHERE id=p_id), facts AS (
  SELECT s.state,
   EXISTS(SELECT 1 FROM course_note_sections n JOIN course_artifacts a ON a.id=n.note_id
    AND a.workspace_id=n.workspace_id AND a.learner_id=n.learner_id AND a.kind='note'
    WHERE n.session_id=s.id) AS note_saved,
   EXISTS(SELECT 1 FROM course_session_slices x WHERE x.session_id=s.id
    AND x.state='ready' AND x.text_content ~ '[^[:space:]]') AS transcript_saved,
   CASE WHEN EXISTS(SELECT 1 FROM classroom_records r WHERE r.id=s.id) THEN
    EXISTS(SELECT 1 FROM classroom_records r
     CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(r.final_manifest->'chunks')='array'
      THEN r.final_manifest->'chunks' ELSE '[]'::jsonb END AS chunks) manifest
     WHERE r.id=s.id AND r.workspace_id=s.workspace_id AND r.learner_id=s.learner_id
      AND jsonb_array_length(manifest.chunks)>0
      AND jsonb_array_length(manifest.chunks)=(SELECT count(*) FROM course_recording_chunks c
       WHERE c.workspace_id=s.workspace_id AND c.learner_id=s.learner_id AND c.session_key=s.id)
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(manifest.chunks) WITH ORDINALITY m(part,ordinal)
       WHERE NOT EXISTS(SELECT 1 FROM course_recording_chunks c
        WHERE c.workspace_id=s.workspace_id AND c.learner_id=s.learner_id AND c.session_key=s.id
         AND c.sequence=m.ordinal-1 AND m.part->'sequence'=to_jsonb(c.sequence)
         AND m.part->'size'=to_jsonb(c.size_bytes) AND m.part->>'sha256'=c.sha256
         AND btrim(c.object_key)<>'')))
   ELSE EXISTS(SELECT 1 FROM course_session_slices x WHERE x.session_id=s.id AND btrim(x.object_key)<>'') END AS audio_saved
  FROM session s
 ) SELECT jsonb_build_object('noteSaved',note_saved,'audioSaved',audio_saved,
  'recordingPartsSaved',(SELECT count(*) FROM course_recording_chunks c JOIN session s
   ON c.workspace_id=s.workspace_id AND c.learner_id=s.learner_id AND c.session_key=s.id
   WHERE c.size_bytes>0 AND btrim(c.object_key)<>''),
  'transcriptSaved',transcript_saved,'artifactSaved',note_saved,
  'deliveryError',CASE WHEN state='complete' AND NOT note_saved
   THEN CASE WHEN transcript_saved THEN 'course_note_missing' ELSE 'course_content_empty' END END)
 FROM facts
$$;
REVOKE ALL ON FUNCTION console_course_session_outcome_v1(uuid) FROM PUBLIC;

DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$WHEN s.kind='classroom' THEN 'paused'$old$,$new$WHEN s.kind='classroom' THEN 'active'$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_classroom_state_boundary_missing';END IF;EXECUTE definition;
 definition:=pg_get_functiondef('console_business_v2(integer,integer,text,text,uuid)'::regprocedure);previous:=definition;
 definition:=replace(definition,$old$'running','queued','paused'$old$,$new$'running','queued','paused','active'$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_active_filter_boundary_missing';END IF;
 previous:=definition;
 definition:=replace(definition,$old$count(*) FILTER(WHERE state='paused') AS paused,$old$,$new$count(*) FILTER(WHERE state='paused') AS paused,count(*) FILTER(WHERE state='active') AS active,$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_active_summary_boundary_missing';END IF;
 previous:=definition;
 definition:=replace(definition,$old$state IN('queued','running','paused')$old$,$new$state IN('queued','running','paused','active')$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_active_module_boundary_missing';END IF;EXECUTE definition;
END $$;
