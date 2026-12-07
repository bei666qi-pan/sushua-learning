-- Record the model receipt and draft publication in one transaction.
CREATE FUNCTION complete_flashcard_generation_v1(p_job uuid,p_attempt integer,p_generation uuid,p_usage uuid,p_receipt jsonb,p_cards jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j jobs%ROWTYPE; r flashcard_generation_requests%ROWTYPE; prior jsonb; usage jsonb; card jsonb; source_id text;
BEGIN
 SELECT * INTO j FROM jobs WHERE id=p_job FOR UPDATE;
 prior:=recover_generated_cards_v1(p_job,p_attempt);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 SELECT * INTO r FROM flashcard_generation_requests WHERE job_id=p_job AND workspace_id=j.workspace_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_sources_unavailable'; END IF;
 IF jsonb_typeof(p_cards) IS DISTINCT FROM 'array' OR jsonb_array_length(p_cards)>r.requested_count
 THEN RAISE EXCEPTION 'invalid_card_batch'; END IF;
 FOR card IN SELECT value FROM jsonb_array_elements(p_cards) LOOP
  FOR source_id IN SELECT value FROM jsonb_array_elements_text(card->'source_ids') LOOP
   IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r.sources) s WHERE s->>'id'=source_id)
   THEN RAISE EXCEPTION 'invalid_card_source'; END IF;
  END LOOP;
 END LOOP;
 usage:=p_receipt->'usage';
 IF usage IS NULL OR jsonb_typeof(usage)<>'object' THEN RAISE EXCEPTION 'flashcard_usage_required'; END IF;
 INSERT INTO ai_generations(id,workspace_id,job_id,task_type,provider,model,prompt_version,input_hash,status,schema_valid,grounded,
 input_tokens,cached_tokens,output_tokens,cost,currency,finished_at)
 VALUES(p_generation,j.workspace_id,p_job,'flashcards.generate',p_receipt->>'provider',p_receipt->>'model','material-flashcards-v1',
 encode(sha256(convert_to(jsonb_build_array(r.document_version_id,r.requested_count,r.sources)::text,'UTF8')),'hex'),'succeeded',true,false,
 (usage->>'inputTokens')::integer,(usage->>'cachedTokens')::integer,(usage->>'outputTokens')::integer,(usage->>'cost')::numeric,usage->>'currency',now());
 INSERT INTO ai_usage(id,workspace_id,learner_id,generation_id,provider,model,task_type,input_tokens,cached_tokens,output_tokens,unit_rates,cost,currency,occurred_at)
 VALUES(p_usage,j.workspace_id,j.learner_id,p_generation,p_receipt->>'provider',p_receipt->>'model','flashcards.generate',
 (usage->>'inputTokens')::integer,(usage->>'cachedTokens')::integer,(usage->>'outputTokens')::integer,usage->'unitRates',(usage->>'cost')::numeric,usage->>'currency',now());
 RETURN publish_generated_cards_v1(p_job,p_attempt,p_generation,r.deck_id,p_cards);
END;
$$;
REVOKE ALL ON FUNCTION complete_flashcard_generation_v1(uuid,integer,uuid,uuid,jsonb,jsonb) FROM PUBLIC;
