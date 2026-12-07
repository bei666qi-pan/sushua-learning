-- Official online API list prices checked 2026-11-03. Reporting projection only:
-- never rewrite historical reservations, receipts, energy or provider outcomes.
CREATE TABLE official_api_prices (
 provider text NOT NULL, model text NOT NULL, label text NOT NULL,
 unit text NOT NULL CHECK(unit IN ('million_tokens','page','call','image')),
 input_price numeric(14,6), cached_price numeric(14,6), output_price numeric(14,6), unit_price numeric(14,6),
 rule text NOT NULL DEFAULT 'fixed' CHECK(rule IN ('fixed','minimax_context','volcano_peak')),
 source_url text NOT NULL, verified_on date NOT NULL DEFAULT '2026-11-03',
 PRIMARY KEY(provider,model)
);
ALTER TABLE official_api_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON official_api_prices FROM PUBLIC;
INSERT INTO official_api_prices(provider,model,label,unit,input_price,cached_price,output_price,unit_price,rule,source_url) VALUES
 ('baidu-ocr','general-basic','百度通用文字识别','call',NULL,NULL,NULL,.005,'fixed','https://ai.baidu.com/ai-doc/OCR/9k3h7xuv6'),
 ('baidu-ocr','paddleocr-vl','百度 PaddleOCR-VL','page',NULL,NULL,NULL,.05,'fixed','https://cloud.baidu.com/product/OCR/doc_parser.html'),
 ('mimo','mimo-v2.6-pro','MiMo-V2.6-Pro','million_tokens',3,.025,6,NULL,'fixed','https://mimo.mi.com/models/zh-CN/mimo-v2.6-pro'),
 ('minimax','MiniMax-M3','MiniMax-M3','million_tokens',2.1,.42,8.4,NULL,'minimax_context','https://platform.minimax.cn/docs/pricing/overview'),
 ('volcano','deepseek-v4.1-flash','DeepSeek-V4.1-Flash · 火山','million_tokens',1,.02,4,NULL,'volcano_peak','https://docs.volcengine.com/docs/ark/model-pricing?lang=zh'),
 ('volcano','doubao-embedding-vision','豆包资料编码 · 文本','million_tokens',.7,0,0,NULL,'fixed','https://docs.volcengine.com/docs/ark/model-pricing?lang=zh'),
 ('minimax','image-01','MiniMax 图像生成','image',NULL,NULL,NULL,.025,'fixed','https://platform.minimax.cn/docs/pricing/overview');

CREATE FUNCTION console_api_model_v1(p_model text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN p_model IN('deepseek-v4-1-flash','deepseek-v4-1-flash-260910','deepseek-v4-1-flash-261017') THEN 'deepseek-v4.1-flash'
 WHEN p_model='doubao-embedding-vision-251215' THEN 'doubao-embedding-vision' ELSE p_model END
$$;
CREATE FUNCTION console_api_token_cost_v1(p_provider text,p_model text,p_input bigint,p_cached bigint,p_output bigint,p_at timestamptz)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN p_input>=0 AND p_cached BETWEEN 0 AND p_input AND p_output>=0 AND (p_at IS NOT NULL OR rule<>'volcano_peak') THEN
 ceil(((p_input-p_cached)*input_price+p_cached*cached_price+p_output*output_price)*
 CASE WHEN rule='minimax_context' AND p_input>512000 THEN 2
 WHEN rule='volcano_peak' AND extract(isodow FROM p_at AT TIME ZONE 'Asia/Shanghai') BETWEEN 1 AND 5
 AND (extract(hour FROM p_at AT TIME ZONE 'Asia/Shanghai') BETWEEN 9 AND 11 OR extract(hour FROM p_at AT TIME ZONE 'Asia/Shanghai') BETWEEN 14 AND 17) THEN 2 ELSE 1 END)/1000000 END
 FROM official_api_prices WHERE provider=p_provider AND model=console_api_model_v1(p_model) AND unit='million_tokens'
$$;
CREATE FUNCTION console_api_pricing_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('provider',provider,'model',model,'label',label,'unit',unit,
 'inputPrice',input_price,'cachedPrice',cached_price,'outputPrice',output_price,'unitPrice',unit_price,'rule',rule,
 'sourceUrl',source_url,'verifiedOn',verified_on) ORDER BY provider,model),'[]') FROM official_api_prices
$$;

-- Correct only the untouched free default. Explicit operator prices and old receipts survive.
WITH changed AS (
 UPDATE document_parse_pricing SET price_per_page=.005,version=version+1
 WHERE provider='baidu-ocr' AND product='general-basic' AND price_per_page=0 AND version=0 RETURNING *
) INSERT INTO console_audit(action,target,details)
 SELECT 'parse_pricing.official_default','baidu-ocr/general-basic',jsonb_build_object('before',0,'after',.005,'source','https://ai.baidu.com/ai-doc/OCR/9k3h7xuv6') FROM changed;

-- Future holds use the peak API ceiling. Completed reports price the actual completion slot.
WITH changed AS (
 UPDATE ai_model_budget_policies SET unit_rates='{"schemaVersion":1,"basis":"rate_calculated","rounding":"ceil_6","version":"volcano-deepseek-v4.1-flash-api-peak-20261103","inputPerMillion":"2","cachedInputPerMillion":"0.04","outputPerMillion":"8"}',version=version+1
 WHERE provider='volcano' AND console_api_model_v1(model)='deepseek-v4.1-flash'
 AND unit_rates->>'version' LIKE '%budget-reference%' RETURNING provider,model,task_type
) INSERT INTO console_audit(action,target,details)
 SELECT 'model_pricing.official_api',provider||'/'||model||'/'||task_type,jsonb_build_object('source','https://docs.volcengine.com/docs/ark/model-pricing?lang=zh') FROM changed;

CREATE FUNCTION console_api_cost_entries_v1(p_from timestamptz,p_to timestamptz)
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
 CASE WHEN c.state IN('reserved','unknown') THEN coalesce(p.reserved_cost,0) ELSE 0 END,0::bigint
 FROM library_embedding_calls c LEFT JOIN library_embedding_paid p ON p.id=c.id
 WHERE c.created_at>=p_from AND c.created_at<p_to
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

CREATE FUNCTION console_api_costs_v1(p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH entries AS MATERIALIZED(SELECT * FROM console_api_cost_entries_v1(p_from,p_to)),
 items AS(SELECT provider,model,feature,count(*) AS calls,count(*) FILTER(WHERE state='settled') AS settled,
 CASE WHEN count(cost)>0 OR bool_and(state IN('released','failed')) THEN coalesce(sum(cost),0) END AS cost,coalesce(sum(reserved),0) AS reserved,
 count(*) FILTER(WHERE state='unknown' OR state='settled' AND cost IS NULL) AS unknown
 FROM entries WHERE feature<>'document.parse' GROUP BY provider,model,feature),
 parse_days AS(SELECT (created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,count(*) AS calls,sum(pages) AS pages,
 coalesce(sum(cost),0) AS cost,count(*) FILTER(WHERE state='unknown' OR state='settled' AND cost IS NULL) AS unknown
 FROM entries WHERE feature='document.parse' GROUP BY 1),
 products AS(SELECT provider,model AS product,count(*) AS calls,sum(pages) AS pages,coalesce(sum(cost),0) AS cost,
 coalesce(sum(reserved),0) AS reserved,count(*) FILTER(WHERE state='unknown' OR state='settled' AND cost IS NULL) AS unknown
 FROM entries WHERE feature='document.parse' GROUP BY provider,model),
 totals AS(SELECT date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,created_at AT TIME ZONE 'Asia/Shanghai') AS at,
 coalesce(sum(cost),0) AS cost FROM entries WHERE feature<>'document.parse' GROUP BY 1),
 buckets AS(SELECT generate_series(date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_from AT TIME ZONE 'Asia/Shanghai'),
 date_trunc(CASE WHEN p_to-p_from<=interval '1 day' THEN 'hour' ELSE 'day' END,p_to AT TIME ZONE 'Asia/Shanghai'),CASE WHEN p_to-p_from<=interval '1 day' THEN interval '1 hour' ELSE interval '1 day' END) AS at)
 SELECT jsonb_build_object('basis','official_api_estimate','recorded',coalesce((SELECT sum(cost) FROM entries WHERE feature<>'document.parse'),0),
 'reserved',coalesce((SELECT sum(reserved) FROM entries WHERE feature<>'document.parse'),0),
 'unknown',(SELECT count(*) FROM entries WHERE feature<>'document.parse' AND (state='unknown' OR state='settled' AND cost IS NULL)),
 'calls',(SELECT count(*) FROM entries WHERE feature<>'document.parse'),
 'courseUnpriced',(SELECT count(*) FROM course_jobs WHERE created_at>=p_from AND created_at<p_to AND usage IS NOT NULL AND coalesce(input->>'mode','')<>'visualize'),
 'items',coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY cost DESC,provider,model,feature) FROM items i),'[]'),
 'parsing',jsonb_build_object('cost',coalesce((SELECT sum(cost) FROM entries WHERE feature='document.parse'),0),
 'calls',(SELECT count(*) FROM entries WHERE feature='document.parse'),'pages',coalesce((SELECT sum(pages) FROM entries WHERE feature='document.parse'),0),
 'unknown',(SELECT count(*) FROM entries WHERE feature='document.parse' AND (state='unknown' OR state='settled' AND cost IS NULL)),
 'byDay',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY day) FROM parse_days d),'[]'),
 'byProduct',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY provider,product) FROM products p),'[]')),
 'trend',(SELECT jsonb_agg(jsonb_build_object('at',b.at,'cost',coalesce(t.cost,0)) ORDER BY b.at) FROM buckets b LEFT JOIN totals t ON t.at=b.at),
 'pricing',console_api_pricing_v1(),'from',p_from,'asOf',p_to,
 'coverage','按已记录用量和已核实的在线 API 价格估算，不计套餐、免费额度、资源包折扣或缓存存储费；缺少模型或用量的调用待核价，原账本不变')
$$;
REVOKE ALL ON FUNCTION console_api_model_v1(text),console_api_token_cost_v1(text,text,bigint,bigint,bigint,timestamptz),console_api_pricing_v1(),console_api_cost_entries_v1(timestamptz,timestamptz),console_api_costs_v1(timestamptz,timestamptz) FROM PUBLIC;
DO $$ DECLARE r record;BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE NOT rolsuper AND has_function_privilege(rolname,'console_read_v1(text,integer,integer,text,text,uuid)','EXECUTE') LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION console_api_costs_v1(timestamptz,timestamptz),console_api_pricing_v1() TO %I',r.rolname);
 END LOOP;
END $$;
