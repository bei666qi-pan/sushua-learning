-- Prefer durable paid receipts, including when derived call records were erased.
-- A paid call and its subscription-facing mirror must never both enter totals.
CREATE OR REPLACE FUNCTION console_api_cost_entries_v1(p_from timestamptz,p_to timestamptz)
RETURNS TABLE(created_at timestamptz,provider text,model text,feature text,state text,cost numeric,reserved numeric,pages bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT r.created_at,r.provider,r.model,r.task_type,r.state,
 CASE WHEN r.state='settled' THEN console_api_token_cost_v1(r.provider,r.model,(r.receipt#>>'{usage,inputTokens}')::bigint,
 (r.receipt#>>'{usage,cachedTokens}')::bigint,(r.receipt#>>'{usage,outputTokens}')::bigint,r.finished_at) END,
 CASE WHEN r.state IN('reserved','unknown') THEN r.reserved_cost ELSE 0 END,0::bigint
 FROM ai_budget_reservations r WHERE r.created_at>=p_from AND r.created_at<p_to
 UNION ALL
 SELECT r.created_at,r.provider,r.product,'document.parse',r.state,
 CASE WHEN r.state='settled' THEN r.billed_pages*p.unit_price END,
 CASE WHEN r.state IN('reserved','unknown') THEN r.estimated_pages*p.unit_price ELSE 0 END,
 CASE WHEN r.state='settled' THEN r.billed_pages ELSE 0 END::bigint
 FROM document_parse_usage r LEFT JOIN official_api_prices p ON p.provider=r.provider AND p.model=r.product
 WHERE r.created_at>=p_from AND r.created_at<p_to
 UNION ALL
 SELECT c.created_at,'volcano',c.usage->>'model','library.embedding',
 CASE c.state WHEN 'succeeded' THEN 'settled' WHEN 'rejected' THEN 'released' ELSE c.state END,
 CASE WHEN c.state='succeeded' THEN console_api_token_cost_v1('volcano',c.usage->>'model',(c.usage->>'inputTokens')::bigint,0,0,c.created_at) END,
 0::numeric,0::bigint
 FROM library_embedding_calls c
 WHERE c.created_at>=p_from AND c.created_at<p_to AND NOT EXISTS(SELECT 1 FROM library_embedding_paid p WHERE p.id=c.id)
 UNION ALL
 SELECT p.created_at,'volcano',p.model,'library.embedding',p.state,
 CASE WHEN p.state='settled' THEN console_api_token_cost_v1('volcano',p.model,(p.usage->>'inputTokens')::bigint,0,0,p.finished_at) END,
 CASE WHEN p.state IN('reserved','unknown') THEN p.reserved_cost ELSE 0 END,0::bigint
 FROM library_embedding_paid p WHERE p.created_at>=p_from AND p.created_at<p_to
 UNION ALL
 SELECT r.created_at,r.receipt->>'provider',r.receipt->>'model','learning.visualize',
 CASE WHEN r.cost IS NOT NULL THEN 'settled' WHEN j.state IN('queued','running') THEN 'reserved' ELSE 'unknown' END,
 CASE WHEN r.cost IS NOT NULL AND r.stage='image' THEN (r.receipt->>'images')::numeric*(SELECT unit_price FROM official_api_prices WHERE provider='minimax' AND model='image-01')
 WHEN r.cost IS NOT NULL THEN console_api_token_cost_v1(r.receipt->>'provider',r.receipt->>'model',
 (r.receipt#>>'{usage,prompt_tokens}')::bigint,coalesce((r.receipt#>>'{usage,prompt_cache_hit_tokens}')::bigint,(r.receipt#>>'{usage,prompt_tokens_details,cached_tokens}')::bigint,0),
 (r.receipt#>>'{usage,completion_tokens}')::bigint,NULL::timestamptz) END,
 CASE WHEN r.cost IS NULL THEN r.cap ELSE 0 END,0::bigint
 FROM visual_cost_reservations r LEFT JOIN course_jobs j ON j.id=r.visual_id
 WHERE r.created_at>=p_from AND r.created_at<p_to
$$;

