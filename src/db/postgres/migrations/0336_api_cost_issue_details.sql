-- Share one projection between totals and bounded, read-only issue details.
CREATE FUNCTION console_api_cost_entries_v2(p_from timestamptz,p_to timestamptz)
RETURNS TABLE(
 created_at timestamptz,provider text,model text,feature text,state text,cost numeric,reserved numeric,pages bigint,
 source text,call_id text,error_code text,request_id text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT r.created_at,r.provider,r.model,r.task_type,r.state,
 CASE WHEN r.state='settled' THEN console_api_token_cost_v1(r.provider,r.model,
  (r.receipt#>>'{usage,inputTokens}')::bigint,(r.receipt#>>'{usage,cachedTokens}')::bigint,
  (r.receipt#>>'{usage,outputTokens}')::bigint,r.finished_at) END,
 CASE WHEN r.state IN('reserved','unknown') THEN r.reserved_cost ELSE 0 END,0::bigint,
 'model',r.id::text,CASE WHEN j.attempt=r.job_attempt THEN j.error_code END,coalesce(r.provider_request_id,r.receipt->>'requestId')
 FROM ai_budget_reservations r LEFT JOIN jobs j ON j.id=r.job_id
 WHERE r.created_at>=p_from AND r.created_at<p_to
 UNION ALL
 SELECT r.created_at,r.provider,r.product,'document.parse',r.state,
 CASE WHEN r.state='settled' THEN r.billed_pages*p.unit_price END,
 CASE WHEN r.state IN('reserved','unknown') THEN r.estimated_pages*p.unit_price ELSE 0 END,
 CASE WHEN r.state='settled' THEN r.billed_pages ELSE 0 END::bigint,
 'parse',r.id::text,r.error_code,NULL::text
 FROM document_parse_usage r LEFT JOIN official_api_prices p ON p.provider=r.provider AND p.model=r.product
 WHERE r.created_at>=p_from AND r.created_at<p_to
 UNION ALL
 SELECT c.created_at,'volcano',c.usage->>'model','library.embedding',
 CASE c.state WHEN 'succeeded' THEN 'settled' WHEN 'rejected' THEN 'released' ELSE c.state END,
 CASE WHEN c.state='succeeded' THEN console_api_token_cost_v1('volcano',c.usage->>'model',
  (c.usage->>'inputTokens')::bigint,0,0,c.created_at) END,
 0::numeric,0::bigint,'embedding',c.id::text,c.error_code,c.usage->>'requestId'
 FROM library_embedding_calls c
 WHERE c.created_at>=p_from AND c.created_at<p_to
  AND NOT EXISTS(SELECT 1 FROM library_embedding_paid p WHERE p.id=c.id)
 UNION ALL
 SELECT p.created_at,'volcano',p.model,'library.embedding',p.state,
 CASE WHEN p.state='settled' THEN console_api_token_cost_v1('volcano',p.model,
  (p.usage->>'inputTokens')::bigint,0,0,p.finished_at) END,
 CASE WHEN p.state IN('reserved','unknown') THEN p.reserved_cost ELSE 0 END,0::bigint,
 'embedding',p.id::text,c.error_code,coalesce(p.usage->>'requestId',c.usage->>'requestId')
 FROM library_embedding_paid p LEFT JOIN library_embedding_calls c ON c.id=p.id
 WHERE p.created_at>=p_from AND p.created_at<p_to
 UNION ALL
 SELECT r.created_at,r.receipt->>'provider',r.receipt->>'model','learning.visualize',
 CASE WHEN r.cost IS NOT NULL THEN 'settled' WHEN j.state IN('queued','running') THEN 'reserved' ELSE 'unknown' END,
 CASE WHEN r.cost IS NOT NULL AND r.stage='image' THEN (r.receipt->>'images')::numeric*
  (SELECT unit_price FROM official_api_prices WHERE provider='minimax' AND model='image-01')
 WHEN r.cost IS NOT NULL THEN console_api_token_cost_v1(r.receipt->>'provider',r.receipt->>'model',
  (r.receipt#>>'{usage,prompt_tokens}')::bigint,
  coalesce((r.receipt#>>'{usage,prompt_cache_hit_tokens}')::bigint,(r.receipt#>>'{usage,prompt_tokens_details,cached_tokens}')::bigint,0),
  (r.receipt#>>'{usage,completion_tokens}')::bigint,NULL::timestamptz) END,
 CASE WHEN r.cost IS NULL THEN r.cap ELSE 0 END,0::bigint,
 'visual',r.visual_id::text||':'||r.stage,j.error_code,r.receipt->>'requestId'
 FROM visual_cost_reservations r LEFT JOIN course_jobs j ON j.id=r.visual_id
 WHERE r.created_at>=p_from AND r.created_at<p_to
 UNION ALL
 SELECT r.created_at,coalesce(r.entry#>>'{response,provider}',r.entry#>>'{usage,provider}','unknown'),
 coalesce(r.entry#>>'{response,model}',r.entry#>>'{usage,model}','unknown'),'audio.transcript_correction',
 CASE WHEN r.entry->>'state'='received' AND u.value IS NOT NULL THEN 'settled'
  WHEN u.value->>'cost'='0.000000' THEN 'released' ELSE 'unknown' END,
 CASE WHEN u.value->>'model'='web-search' THEN (u.value->>'cost')::numeric
 WHEN r.entry->>'state'='received' THEN console_api_token_cost_v1(r.entry#>>'{response,provider}',r.entry#>>'{response,model}',
  coalesce(u.value->>'prompt_tokens',u.value->>'input_tokens')::bigint,
  coalesce(u.value->>'prompt_cache_hit_tokens',u.value#>>'{prompt_tokens_details,cached_tokens}',u.value#>>'{input_tokens_details,cached_tokens}','0')::bigint,
  coalesce(u.value->>'completion_tokens',u.value->>'output_tokens')::bigint,r.updated_at) END,
 CASE WHEN r.call_key='terms-v1:web' AND r.entry->>'state'<>'received' AND u.value->>'cost' IS NULL THEN .005 ELSE 0 END,0::bigint,
 'transcript',r.scope||':'||r.source_id::text||':'||r.call_key,NULL::text,r.entry#>>'{response,requestId}'
 FROM audio_transcript_runs r
 CROSS JOIN LATERAL(SELECT coalesce(r.entry#>'{response,usage}',r.entry->'usage') AS value) u
 WHERE r.created_at>=p_from AND r.created_at<p_to
  AND (r.call_key LIKE 'terms-v1:batch:%' OR r.call_key LIKE 'terms-v1:prepare:%' OR r.call_key='terms-v1:web')
$$;

CREATE OR REPLACE FUNCTION console_api_cost_entries_v1(p_from timestamptz,p_to timestamptz)
RETURNS TABLE(created_at timestamptz,provider text,model text,feature text,state text,cost numeric,reserved numeric,pages bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT created_at,provider,model,feature,state,cost,reserved,pages FROM console_api_cost_entries_v2(p_from,p_to)
$$;

CREATE FUNCTION console_api_cost_issues_v1(p_from timestamptz,p_to timestamptz,p_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH issues AS MATERIALIZED(
  SELECT * FROM console_api_cost_entries_v2(p_from,p_to)
  WHERE state='unknown' OR state='settled' AND cost IS NULL
 ), page AS(
  SELECT source||':'||call_id AS id,source,call_id AS "callId",created_at AS "createdAt",
   provider,model,feature,state,error_code AS "errorCode",request_id AS "requestId"
  FROM issues ORDER BY created_at DESC,source,call_id
  LIMIT 50 OFFSET (greatest(1,least(coalesce(p_page,1),100000))-1)*50
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM issues),'page',greatest(1,least(coalesce(p_page,1),100000)),
  'pageSize',50,'items',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p."createdAt" DESC,p.id) FROM page p),'[]'))
$$;
REVOKE ALL ON FUNCTION console_api_cost_entries_v2(timestamptz,timestamptz),console_api_cost_issues_v1(timestamptz,timestamptz,integer) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper
  AND has_function_privilege(rolname,'console_api_costs_v1(timestamptz,timestamptz)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_api_cost_issues_v1(timestamptz,timestamptz,integer) TO %I',r.rolname);
 END LOOP;
END $$;
