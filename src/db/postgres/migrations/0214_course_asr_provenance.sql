-- Before this release non-MiMo classroom recognition always used MiniMax ASR,
-- but its checkpoint was incorrectly labelled with the primary text model.
-- Preserve the originally reported target and every status/cost/trace field.
UPDATE course_work_items
SET checkpoint=jsonb_set(checkpoint,'{asr}',
 (checkpoint->'asr')||jsonb_build_object(
  'reportedTarget',jsonb_build_object('provider',checkpoint->'asr'->'provider','model',checkpoint->'asr'->'model'),
  'provider','minimax','model','asr-1.0'))
WHERE kind='asr' AND checkpoint->'asr'->>'provider'='volcano';

UPDATE course_work_items
SET checkpoint=jsonb_set(checkpoint,'{recognitions}',(
 SELECT jsonb_agg(CASE WHEN entry->>'provider'='volcano' THEN entry||jsonb_build_object(
  'reportedTarget',jsonb_build_object('provider',entry->'provider','model',entry->'model'),
  'provider','minimax','model','asr-1.0') ELSE entry END ORDER BY ordinal)
 FROM jsonb_array_elements(checkpoint->'recognitions') WITH ORDINALITY AS items(entry,ordinal)))
WHERE kind='finalize' AND jsonb_typeof(checkpoint->'recognitions')='array'
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(checkpoint->'recognitions') entry WHERE entry->>'provider'='volcano');
