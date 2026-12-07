import {runLibraryEmbedding} from './embedding-router';
import {Pool} from 'pg';
import {createPostgresRuntime,type PostgresRuntime} from '@/db/postgres/runtime';
import {createVolcanoEmbeddingClient,EMBEDDING_PROFILE,EMBEDDING_BATCH_SIZE,EmbeddingFailure} from '@/features/ai/volcano-embedding';
import {readAiControl} from '@/features/ai/ai-control';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import type {TeacherSource} from './teacher-sources';

type Client=NonNullable<ReturnType<typeof createVolcanoEmbeddingClient>>;
export type SemanticCandidate=Omit<TeacherSource,'citation'>&{score:number};
export type EmbeddingEnergy={source:'chat'|'course';id:string};
export type SemanticScope={workspaceId:string;documentVersionId:string|null};
export class SemanticSearchUnavailable extends Error{}
type SearchOptions={energy?:EmbeddingEnergy;signal?:AbortSignal;workspaceId?:string;blockIds?:string[];scope?:SemanticScope[];client?:Client|null};
export type EmbeddingBatchRow={id:string;workspace_id:string;document_version_id:string;learner_id:string;lease_token:string;text_content:string};
/** No query encoding until a ready, authorized index and funded parent request
 * exist. Pending and unavailable indexes are not represented as no matches. */
export async function readSemanticLibrarySources(runtime:PostgresRuntime,learnerId:string,question:string,options:SearchOptions={}):Promise<SemanticCandidate[]>{
 options.signal?.throwIfAborted();
 if(!question.trim()||!options.energy||options.blockIds?.length===0||options.scope?.length===0)return [];
 const actor={learnerId,...(options.workspaceId?{workspaceId:options.workspaceId}:{})};
 const readActor=options.scope?{learnerId}:actor;
 const params:unknown[]=[learnerId,EMBEDDING_PROFILE,options.blockIds??null,options.scope?JSON.stringify(options.scope):null];
 // Existing OCR blocks were excluded by the old indexer. Queue only this
 // authorized scope and let the existing worker, budgets and receipts apply.
 if(options.scope||options.blockIds)await runtime.withTenant(readActor,tx=>tx.query('SELECT queue_scoped_ocr_embeddings_v1($1::jsonb,$2::uuid[])',[options.scope?JSON.stringify(options.scope):null,options.blockIds??null]));
 // Course searches use only scopes/IDs from independently resolved assistant
 // context. Global searches remain restricted to personally owned workspaces.
 const from=`FROM library_embedding_chunks e
  JOIN blocks b ON b.id=e.block_id AND b.workspace_id=e.workspace_id AND b.deleted_at IS NULL AND b.source_hash=e.source_hash
  JOIN documents d ON d.current_version_id=e.document_version_id AND d.workspace_id=e.workspace_id AND d.deleted_at IS NULL
  JOIN document_versions v ON v.id=d.current_version_id AND v.status='ready'
  JOIN workspaces w ON w.id=e.workspace_id AND w.deleted_at IS NULL
  JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$1 AND m.role IN('owner','editor')
  JOIN pages p ON p.id=b.page_id AND p.workspace_id=e.workspace_id
  WHERE e.state='ready' AND e.profile=$2 AND (($3::uuid[] IS NULL AND $4::jsonb IS NULL AND w.created_by_learner_id=$1) OR e.block_id=ANY($3::uuid[])
   OR EXISTS(SELECT 1 FROM jsonb_to_recordset($4::jsonb) s("workspaceId" uuid,"documentVersionId" uuid)
    WHERE s."workspaceId"=e.workspace_id AND (s."documentVersionId" IS NULL OR s."documentVersionId"=e.document_version_id)))
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v.parse_coverage->'pages')='array' THEN v.parse_coverage->'pages' ELSE '[]'::jsonb END) risk
   WHERE risk->>'status'='ocr' AND risk->>'reason'='visual_context_unverified' AND risk->>'pageNumber'=p.page_number::text)`;
 if(options.scope||options.blockIds){
  const ocrPending=await runtime.withTenant(readActor,tx=>tx.query<{state:string}>(`SELECT e.state ${from.replace("e.state='ready'","e.state<>'ready'")} AND b.block_type='image' LIMIT 1`,params));
  if(ocrPending.rows.length)throw new SemanticSearchUnavailable(['queued','running'].includes(ocrPending.rows[0].state)?'semantic_index_pending':'semantic_search_unavailable');
 }
 const ready=await runtime.withTenant(readActor,tx=>tx.query(`SELECT 1 ${from} LIMIT 1`,params));
 if(!ready.rows.length){
  const pending=await runtime.withTenant(readActor,tx=>tx.query<{state:string}>(`SELECT e.state ${from.replace("e.state='ready'","e.state<>'ready'")} LIMIT 1`,params));
  if(pending.rows.length)throw new SemanticSearchUnavailable(['queued','running'].includes(pending.rows[0].state)?'semantic_index_pending':'semantic_search_unavailable');
  return [];
 }
 const vectors=await runLibraryEmbedding(runtime,actor,[question.slice(0,4000)],options.energy,{kind:'query',signal:options.signal,client:options.client});
 return runtime.withTenant(readActor,async tx=>{
  await requireSiteOrTaskConsent(tx,learnerId,undefined);
  await tx.query("SET LOCAL hnsw.ef_search=100");
  await tx.query("SET LOCAL hnsw.iterative_scan='strict_order'");
  const rows=await tx.query<SemanticCandidate>(`SELECT b.id,e.workspace_id AS "workspaceId",e.document_version_id AS "documentVersionId",
   d.filename AS title,p.page_number AS page,e.text_content AS text,b.source_start_ms AS "startMs",(b.block_type='image') AS "recognizedFromImage",
   (SELECT r.id FROM classroom_records r WHERE r.workspace_id=e.workspace_id AND r.learner_id=$1 LIMIT 1) AS "classroomId",
   1-(e.embedding <=> $5::vector) AS score ${from}
   AND e.embedding <=> $5::vector < 0.75
   ORDER BY e.embedding <=> $5::vector LIMIT 32`,[...params,JSON.stringify(vectors[0])]);
  if(!rows.rows.length){
   const pending=await tx.query<{state:string}>(`SELECT e.state ${from.replace("e.state='ready'","e.state<>'ready'")} LIMIT 1`,params);
   if(pending.rows.length)throw new SemanticSearchUnavailable(['queued','running'].includes(pending.rows[0].state)?'semantic_index_pending':'semantic_search_unavailable');
  }
  return rows.rows;
 });
}

/** One workspace/version per lease; successful batches survive later failures. */
export async function processEmbeddingBatch(runtime:PostgresRuntime,batch:EmbeddingBatchRow[],client:Client|null,signal?:AbortSignal,options:{meteredFetcher?:typeof fetch}={}){
 if(!batch.length)return;
 const first=batch[0],actor={learnerId:first.learner_id,workspaceId:first.workspace_id},ids=batch.map(r=>r.id),texts=batch.map(r=>r.text_content);
 if(batch.length>EMBEDDING_BATCH_SIZE||batch.some(r=>r.workspace_id!==first.workspace_id||r.document_version_id!==first.document_version_id||r.lease_token!==first.lease_token))throw Error('invalid_embedding_batch');
 try{
  signal?.throwIfAborted();
  await runtime.withTenant(actor,async tx=>{
   await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   const live=await tx.query(`SELECT id FROM library_embedding_chunks WHERE id=ANY($1::uuid[]) AND state='running' AND lease_token=$2 AND lease_until>now()`,[ids,first.lease_token]);
   if(live.rows.length!==batch.length)throw Error('embedding_lease_expired');
  });
  await runLibraryEmbedding(runtime,actor,texts,{source:'document',id:first.document_version_id},{kind:'index',client,signal,meteredFetcher:options.meteredFetcher,
   onReserved:async(callId,indices)=>{await runtime.withTenant(actor,async tx=>{
    const selected=indices.map(i=>ids[i]);const live=await tx.query<{id:string}>(`UPDATE library_embedding_chunks SET call_id=CASE WHEN id=ANY($4::uuid[]) THEN $3 ELSE call_id END,lease_until=now()+interval '2 minutes'
     WHERE id=ANY($1::uuid[]) AND state='running' AND lease_token=$2 AND lease_until>now() RETURNING id`,[ids,first.lease_token,callId,selected]);
    if(selected.some(id=>!live.rows.some(r=>r.id===id)))throw Error('embedding_lease_expired');
   });},
   onReady:async(vectors,_callId,indices)=>{await runtime.withTenant(actor,async tx=>{
    await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
    for(const [n,i] of indices.entries())await tx.query(`UPDATE library_embedding_chunks e SET embedding=$3::vector,state='ready',lease_token=NULL,lease_until=NULL,updated_at=now()
     WHERE e.id=$1 AND e.state='running' AND e.lease_token=$2 AND e.lease_until>now()
     AND EXISTS(SELECT 1 FROM blocks b JOIN documents d ON d.current_version_id=b.document_version_id AND d.deleted_at IS NULL WHERE b.id=e.block_id AND b.deleted_at IS NULL AND b.source_hash=e.source_hash)`,[ids[i],first.lease_token,JSON.stringify(vectors[n])]);
   });}
  });
 }catch(error){
  const code=error instanceof Error?error.message:'embedding_interrupted';
  await runtime.withTenant(actor,tx=>tx.query(`WITH outcomes AS(
   SELECT c.id,a.state,a.error_code FROM library_embedding_chunks c LEFT JOIN library_embedding_calls a ON a.id=c.call_id
   WHERE c.id=ANY($1::uuid[]) AND c.state='running' AND c.lease_token=$2
  ) UPDATE library_embedding_chunks c SET state=CASE
   WHEN o.state IS NULL OR o.state='rejected' AND o.error_code IN('budget_exceeded','embedding_not_configured','embedding_metered_not_configured','embedding_policy_changed','model_budget_not_configured','ai_disabled','account_banned','ai_consent_required','embedding_cancelled') THEN 'queued'
   WHEN o.state='rejected' AND (o.error_code IN('capacity_site_full','embedding_http_429') OR o.error_code ~ '^embedding_http_5[0-9][0-9]$') AND c.attempts<3 THEN 'queued'
   WHEN o.state='rejected' THEN 'failed' ELSE 'unknown' END,
   attempts=CASE WHEN o.state IS NULL OR o.state='rejected' AND o.error_code='embedding_cancelled' THEN greatest(0,c.attempts-1) ELSE c.attempts END,
   run_after=now()+interval '60 seconds',lease_token=NULL,lease_until=NULL,updated_at=now()
   FROM outcomes o WHERE c.id=o.id`,[ids,first.lease_token]));
  if(!['ai_disabled','ai_consent_required','budget_exceeded','model_budget_not_configured','embedding_metered_not_configured','energy_insufficient','energy_confirmation_required','account_banned','embedding_cancelled'].includes(code))throw error;
 }
}

export function startLibraryEmbeddingWorker(){
 const connection=process.env.DATABASE_WORKER_URL??process.env.DATABASE_URL;
 if(!connection)return {async close(){}};
 const pool=new Pool({connectionString:connection,max:1}),runtime=createPostgresRuntime({connectionString:connection,maxConnections:2});
 const abort=new AbortController();let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,active:Promise<void>|undefined;
 async function tick(){
  try{
   const client=createVolcanoEmbeddingClient();
   const policy=(await pool.query<{data:{mode:string}}>('SELECT library_embedding_policy_v1() AS data')).rows[0].data;
   if(policy.mode!=='disabled'&&(client||policy.mode==='metered_only')){readAiControl('library.embedding',128,15000);const batch=(await pool.query<EmbeddingBatchRow>('SELECT * FROM claim_library_embeddings_v1()')).rows;await processEmbeddingBatch(runtime,batch,client,abort.signal);}
  }catch(error){if(!abort.signal.aborted&&!(error instanceof Error&&error.message==='ai_disabled'))console.error('library_embedding_worker_unavailable',error instanceof EmbeddingFailure?error.code:'retry_pending');}
  finally{if(!stopped)timer=setTimeout(launch,5000);}
 }
 function launch(){active=tick();}
 launch();
 return {async close(){stopped=true;clearTimeout(timer);const deadline=setTimeout(()=>abort.abort(),30000);try{await active;}finally{clearTimeout(deadline);await Promise.all([pool.end(),runtime.close()]);}}};
}
