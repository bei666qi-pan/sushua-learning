-- Processing can finish on silence. Delivery requires a saved note; recording
-- evidence comes from the original frozen upload, independently of transcription.
CREATE FUNCTION console_course_session_outcome_v1(p_id uuid) RETURNS jsonb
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
  'transcriptSaved',transcript_saved,'artifactSaved',note_saved,
  'deliveryError',CASE WHEN state='complete' AND NOT note_saved
   THEN CASE WHEN transcript_saved THEN 'course_note_missing' ELSE 'course_content_empty' END END)
 FROM facts
$$;
REVOKE ALL ON FUNCTION console_course_session_outcome_v1(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION console_business_outcome_v2(p_source text,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF p_source='course' THEN
  SELECT console_course_session_outcome_v1(s.id)-'deliveryError' INTO result FROM course_sessions s WHERE s.id=p_id;
 END IF;
 RETURN coalesce(result,console_business_outcome_before_progressive_v2(p_source,p_id))
  || CASE WHEN p_source='preparation' AND console_preparation_source_complete_v1(p_id)
   THEN jsonb_build_object('sourceLimited',true,'capacityCount',(SELECT target_count FROM learning_preparations WHERE id=p_id))
   ELSE '{}'::jsonb END;
END $$;

-- Keep all existing root deduplication, identity and historical-source rules.
-- List, detail, trend and completion-rate readers already share this projection.
DO $$ DECLARE definition text;previous text;BEGIN
 definition:=pg_get_functiondef('console_requests_v2(timestamptz,timestamptz)'::regprocedure);previous:=definition;
 definition:=replace(definition,
  $old$CASE s.state WHEN 'active' THEN CASE WHEN s.kind='classroom' THEN 'paused' ELSE 'running' END WHEN 'finishing' THEN 'running' ELSE s.state END$old$,
  $new$CASE s.state WHEN 'active' THEN CASE WHEN s.kind='classroom' THEN 'paused' ELSE 'running' END WHEN 'finishing' THEN 'running'
   WHEN 'complete' THEN CASE WHEN delivery.outcome->>'deliveryError' IS NOT NULL THEN 'partial' ELSE 'complete' END ELSE s.state END$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_session_delivery_state_not_updated';END IF;
 previous:=definition;
 definition:=replace(definition,
  $old$ELSE (SELECT i.error FROM course_work_items i WHERE i.session_id=s.id AND i.state='failed' ORDER BY i.created_at DESC LIMIT 1) END$old$,
  $new$ELSE coalesce((SELECT i.error FROM course_work_items i WHERE i.session_id=s.id AND i.state='failed' ORDER BY i.created_at DESC LIMIT 1),delivery.outcome->>'deliveryError') END$new$);
 IF definition=previous THEN RAISE EXCEPTION 'console_session_delivery_reason_not_updated';END IF;
 previous:=definition;
 definition:=replace(definition,'FROM course_sessions s WHERE s.created_at>=p_from AND s.created_at<p_to',
  'FROM course_sessions s CROSS JOIN LATERAL console_course_session_outcome_v1(s.id) delivery(outcome) WHERE s.created_at>=p_from AND s.created_at<p_to');
 IF definition=previous THEN RAISE EXCEPTION 'console_session_delivery_facts_not_updated';END IF;
 EXECUTE definition;
END $$;
