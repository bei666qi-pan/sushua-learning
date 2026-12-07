-- Retire the generator's boilerplate, preserving evidence, coverage and every old version.
DO $$
DECLARE item record;
BEGIN
 FOR item IN SELECT id FROM course_artifacts
  WHERE kind='note' AND body->>'noteRole'='material-summary'
   AND body#>'{content,content,0}'='{"type":"paragraph","content":[{"type":"text","text":"部分原文尚未完整识别，本笔记仅整理当前可用内容。"}]}'::jsonb
 LOOP
  -- Match the publisher's job-before-artifact lock order.
  PERFORM id FROM course_jobs WHERE id=item.id FOR UPDATE;
  UPDATE course_artifacts SET
   body=CASE WHEN CASE WHEN jsonb_typeof(body#>'{summaryProgress,generatedNodes}')='number'
     THEN (body#>>'{summaryProgress,generatedNodes}')::numeric>=1 ELSE false END
    THEN jsonb_set(body#-'{content,content,0}','{summaryProgress,generatedNodes}',to_jsonb((body#>>'{summaryProgress,generatedNodes}')::numeric-1))
    ELSE body#-'{content,content,0}' END,
   version=version+1,updated_at=now()
  WHERE id=item.id AND kind='note' AND body->>'noteRole'='material-summary'
   AND body#>'{content,content,0}'='{"type":"paragraph","content":[{"type":"text","text":"部分原文尚未完整识别，本笔记仅整理当前可用内容。"}]}'::jsonb;
  IF FOUND THEN
   UPDATE course_jobs SET note_delivery=jsonb_set(note_delivery,'{generatedNodes}',to_jsonb((note_delivery->>'generatedNodes')::numeric-1))
   WHERE id=item.id AND CASE WHEN jsonb_typeof(note_delivery->'generatedNodes')='number'
    THEN (note_delivery->>'generatedNodes')::numeric>=1 ELSE false END;
  END IF;
 END LOOP;
END $$;
