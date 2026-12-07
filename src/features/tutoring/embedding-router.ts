import {createHash,randomUUID} from 'node:crypto';
import type {PostgresRuntime,TenantContext} from '@/db/postgres/runtime';
import {readAiControl} from '@/features/ai/ai-control';
import {readEmbeddingPolicy,meteredEmbeddingKey} from '@/features/ai/embedding-policy';
import {createVolcanoEmbeddingClient,createMeteredEmbeddingClient,EmbeddingFailure,EMBEDDING_MODEL,EMBEDDING_PROFILE,type EmbeddingUsage} from '@/features/ai/volcano-embedding';
type Client=NonNullable<ReturnType<typeof createVolcanoEmbeddingClient>>;
type Energy={source:string;id:string};
type Options={kind:'index'|'query';signal?:AbortSignal;client?:Client|null;meteredFetcher?:typeof fetch;onReserved?:(id:string,indices:number[])=>Promise<void>;onReady?:(vectors:number[][],id:string,indices:number[])=>Promise<void>};
/** One routing seam for queries and background indexing. Each paid request has
 * its own budget hold and receipt; partial index results commit immediately. */
export async function runLibraryEmbedding(runtime:PostgresRuntime,actor:TenantContext,texts:string[],energy:Energy,options:Options):Promise<number[][]>{
 readAiControl('library.embedding',128,15000);options.signal?.throwIfAborted();
 const policy=await runtime.withTenant(actor,readEmbeddingPolicy);
 if(policy.mode==='disabled')throw Error('ai_disabled');
 const indices=texts.map((_,i)=>i);
 async function attempt(route:'subscription'|'metered',selected:number[],parent?:string,reason?:string){
  options.signal?.throwIfAborted();const id=randomUUID(),input=selected.map(i=>texts[i]);let paid=false,finished=false;
  await runtime.withTenant(actor,tx=>tx.query('SELECT reserve_library_embedding_call_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,actor.workspaceId??null,options.kind,createHash('sha256').update(JSON.stringify(input)).digest('hex'),input.reduce((n,t)=>n+t.length,0),energy.source,energy.id,route,parent??null,reason??null]));
  const finish=async(state:'succeeded'|'rejected'|'unknown',usage:EmbeddingUsage|null,code:string|null)=>runtime.withTenant(actor,async tx=>{
   let receipt:unknown=usage;
   if(paid)receipt=(await tx.query<{data:unknown}>('SELECT finish_library_embedding_paid_v1($1,$2,$3::jsonb) AS data',[id,state,usage?JSON.stringify(usage):null])).rows[0].data;
   await tx.query('SELECT finish_library_embedding_call_v1($1,$2,$3::jsonb,$4) WHERE EXISTS(SELECT 1 FROM library_embedding_calls WHERE id=$1 AND state=\'reserved\')',[id,state,receipt?JSON.stringify(receipt):null,code]);
  });
  try{
   let client:Client|null|undefined;
   if(route==='subscription')client=options.client===undefined?createVolcanoEmbeddingClient():options.client;
   else{
    const snapshot=await runtime.withTenant(actor,async tx=>(await tx.query<{data:typeof policy|null}>('SELECT reserve_library_embedding_paid_v1($1,$2,$3) AS data',[id,Buffer.byteLength(input[0],'utf8')+512,policy.version])).rows[0].data);
    if(!snapshot)throw new EmbeddingFailure('budget_exceeded','rejected');paid=true;
    let apiKey:string|undefined;try{apiKey=meteredEmbeddingKey(snapshot);}catch{throw new EmbeddingFailure('embedding_secret_unavailable','rejected');}if(!apiKey)throw new EmbeddingFailure('embedding_metered_not_configured','rejected');
    client=createMeteredEmbeddingClient({apiKey,model:snapshot.model,timeoutMs:readAiControl('library.embedding',128,snapshot.timeout_ms).timeoutMs},options.meteredFetcher);
   }
   if(!client)throw new EmbeddingFailure('embedding_not_configured','rejected');
   await options.onReserved?.(id,selected);
   const result=await client.embed(input,options.signal);await finish('succeeded',result.usage,null);finished=true;
   await options.onReady?.(result.vectors,id,selected);return {id,vectors:result.vectors};
  }catch(error){
   if(finished)throw error;
   const raw=error instanceof Error?error.message:'embedding_interrupted';
   const knownUnsent=['budget_exceeded','embedding_not_configured','embedding_metered_not_configured','embedding_policy_changed','embedding_lease_expired','embedding_secret_unavailable','model_budget_not_configured','ai_disabled','account_banned','ai_consent_required'].includes(raw);
   const failure=error instanceof EmbeddingFailure?error:new EmbeddingFailure(raw,knownUnsent?'rejected':'unknown');
   const unsent=knownUnsent||failure.outcome==='rejected'&&['capacity_site_full','invalid_embedding_input','embedding_cancelled'].includes(failure.code);
   const usage:EmbeddingUsage={provider:'volcano',model:route==='subscription'?EMBEDDING_MODEL:policy.model,profile:EMBEDDING_PROFILE,basis:route==='subscription'?'subscription':'rate_calculated',requests:unsent?0:1,inputTokens:null,cost:null,...(failure.requestId?{requestId:failure.requestId}:{})};
   await finish(failure.outcome,usage,failure.code);throw Object.assign(failure,{callId:id});
  }
 }
 let parent:string|undefined,reason:string|undefined;
 if(policy.mode!=='metered_only')try{return (await attempt('subscription',indices)).vectors;}
 catch(error){
  options.signal?.throwIfAborted();
  if(policy.mode!=='auto'||!(error instanceof EmbeddingFailure)||error.outcome!=='rejected'||!['embedding_http_429','capacity_site_full'].includes(error.code))throw error;
  parent=(error as EmbeddingFailure&{callId:string}).callId;reason=error.code;
 }
 if(!policy.secret||!policy.input_per_million)throw new EmbeddingFailure('embedding_metered_not_configured','rejected');
 const vectors:number[][]=[];
 for(const i of indices){const result=await attempt('metered',[i],parent,reason);vectors[i]=result.vectors[0];}
 return vectors;
}
