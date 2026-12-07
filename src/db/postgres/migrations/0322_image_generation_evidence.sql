-- Visual inputs are frozen original-image blocks, not generated OCR/captions.
-- Both enqueue and worker-read validate the exact private image and source identity.
DO $$ DECLARE signature text;d text;needle text;BEGIN
 FOREACH signature IN ARRAY ARRAY['set_generation_sources_v1(uuid,jsonb)','load_question_generation_input_before_rounds_v2(uuid)'] LOOP
  d:=pg_get_functiondef(signature::regprocedure);
  needle:='AND b.deleted_at IS NULL';
  IF strpos(d,needle)=0 THEN RAISE EXCEPTION 'image_source_validation_boundary_missing';END IF;
  d:=replace(d,needle,$guard$AND (NOT(s ? 'visualEvidence') OR (
    b.block_type='image' AND b.text='图片画面（以原图为准）'
    AND jsonb_typeof(s->'visualEvidence')='object'
    AND b.image_object_key=s->'visualEvidence'->>'objectKey'
    AND b.image_object_key='tenant/'||b.workspace_id||'/'||dv.document_id||'/'||b.document_version_id||'/visual/'||(s->'visualEvidence'->>'sha256')||'.png'
    AND (s->'visualEvidence'->>'sha256') ~ '^[a-f0-9]{64}$'
    AND s->'visualEvidence'->>'pageNumber'='1'
    AND s->>'sourceQuote'=b.text)) AND NOT(s ? 'imageData') AND b.deleted_at IS NULL$guard$);
  EXECUTE d;
 END LOOP;
END $$;
