-- The correction journal is also the single paid-call receipt; derived evidence,
-- frozen context and final projections must not be counted as model requests.
INSERT INTO official_api_prices(provider,model,label,unit,unit_price,source_url)
VALUES('deepseek','web-search','DeepSeek 术语搜索','call',.005,'https://api-docs.deepseek.com/zh-cn/guides/search/') ON CONFLICT DO NOTHING;
ALTER FUNCTION console_api_cost_entries_v1(timestamptz,timestamptz) RENAME TO console_api_cost_entries_before_transcript_v1;
CREATE FUNCTION console_api_cost_entries_v1(p_from timestamptz,p_to timestamptz)
RETURNS TABLE(created_at timestamptz,provider text,model text,feature text,state text,cost numeric,reserved numeric,pages bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT * FROM console_api_cost_entries_before_transcript_v1(p_from,p_to)
 UNION ALL
 SELECT r.created_at,coalesce(r.entry#>>'{response,provider}',r.entry#>>'{usage,provider}','unknown'),
 coalesce(r.entry#>>'{response,model}',r.entry#>>'{usage,model}','unknown'),'audio.transcript_correction',
 CASE WHEN r.entry->>'state'='received' AND u.value IS NOT NULL THEN 'settled' WHEN u.value->>'cost'='0.000000' THEN 'released' ELSE 'unknown' END,
 CASE WHEN u.value->>'model'='web-search' THEN (u.value->>'cost')::numeric
 WHEN r.entry->>'state'='received' THEN console_api_token_cost_v1(r.entry#>>'{response,provider}',r.entry#>>'{response,model}',
 coalesce(u.value->>'prompt_tokens',u.value->>'input_tokens')::bigint,
 coalesce(u.value->>'prompt_cache_hit_tokens',u.value#>>'{prompt_tokens_details,cached_tokens}',u.value#>>'{input_tokens_details,cached_tokens}','0')::bigint,
 coalesce(u.value->>'completion_tokens',u.value->>'output_tokens')::bigint,r.updated_at) END,
 CASE WHEN r.call_key='terms-v1:web' AND r.entry->>'state'<>'received' AND u.value->>'cost' IS NULL THEN .005 ELSE 0 END,0::bigint
 FROM audio_transcript_runs r CROSS JOIN LATERAL (SELECT coalesce(r.entry#>'{response,usage}',r.entry->'usage') AS value) u
 WHERE r.created_at>=p_from AND r.created_at<p_to AND (r.call_key LIKE 'terms-v1:batch:%' OR r.call_key LIKE 'terms-v1:prepare:%' OR r.call_key='terms-v1:web')
$$;
REVOKE ALL ON FUNCTION console_api_cost_entries_v1(timestamptz,timestamptz) FROM PUBLIC;
