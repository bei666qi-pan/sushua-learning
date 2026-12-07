import {providerEnvironment} from './provider-settings';
import {readAiControl} from './ai-control';
import {capacityFetch,ProviderCapacityNotSent} from '../capacity/provider-fetch';

export const EMBEDDING_MODEL='doubao-embedding-vision';
export const EMBEDDING_PROFILE='doubao-embedding-vision-251215:1024:v1';
export const EMBEDDING_DIMENSIONS=1024;
export const EMBEDDING_BATCH_SIZE=10;
export type EmbeddingUsage={provider:'volcano';model:string;profile:string;basis:'subscription'|'rate_calculated';requests:0|1;inputTokens:number|null;cost:string|null;requestId?:string};
export class EmbeddingFailure extends Error{
 constructor(readonly code:string,readonly outcome:'rejected'|'unknown',readonly requestId?:string){super(code);}
}
type Options={env?:Readonly<Record<string,string|undefined>>;fetcher?:typeof fetch;control?:()=>{timeoutMs:number}};

/** Coding Plan only: never translate a subscription credential to a metered URL. */
export function createVolcanoEmbeddingClient(options:Options={}){
 const original=options.env??process.env;
 if(original.SUSHUA_LIBRARY_EMBEDDING==='disabled')return null;
 const env=original===process.env||original.DATA_DIR!==undefined?providerEnvironment(original):original;
 const route=env.AI_MODEL_ROUTING_JSON?JSON.parse(env.AI_MODEL_ROUTING_JSON):undefined;
 const target=[route?.primary,route?.fallback].find(t=>t?.provider==='volcano');
 const baseUrl=env.VOLCANO_BASE_URL??target?.baseUrl,apiKey=env.VOLCANO_API_KEY?.trim();
 if(!apiKey||!['https://ark.cn-beijing.volces.com/api/coding/v3','https://ark.cn-beijing.volces.com/api/plan/v3'].includes(baseUrl??''))return null;
 return {async embed(texts:string[],parentSignal?:AbortSignal){
  if(parentSignal?.aborted)throw new EmbeddingFailure('embedding_cancelled','rejected');
  if(!texts.length||texts.length>EMBEDDING_BATCH_SIZE||texts.some(t=>!t.trim()||t.length>4000)||texts.reduce((n,t)=>n+t.length,0)>64000)throw new EmbeddingFailure('invalid_embedding_input','rejected');
  const {timeoutMs}=(options.control??(()=>readAiControl('library.embedding',128,15000)))();
  const timer=AbortSignal.timeout(timeoutMs),signal=parentSignal?AbortSignal.any([parentSignal,timer]):timer;
  let requestId:string|undefined;
  try{
   const response=await (options.fetcher??capacityFetch('volcano',fetch,{waitMs:500}))(`${baseUrl}/embeddings`,{
    method:'POST',redirect:'error',headers:{authorization:`Bearer ${apiKey}`,'content-type':'application/json'},
    body:JSON.stringify({model:EMBEDDING_MODEL,input:texts,dimensions:EMBEDDING_DIMENSIONS,encoding_format:'float'}),signal,
   });
   const trace=response.headers.get('x-request-id');if(trace&&/^[\w.:-]{1,200}$/.test(trace))requestId=trace;
   if(!response.ok){await response.body?.cancel();throw new EmbeddingFailure(`embedding_http_${response.status}`,response.status>=500?'unknown':'rejected',requestId);}
   const reader=response.body?.getReader();if(!reader)throw Error('embedding_invalid_response');
   let size=0;const chunks:Uint8Array[]=[];
   try{while(true){signal.throwIfAborted();const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>2_000_000)throw Error('embedding_response_too_large');chunks.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(![EMBEDDING_MODEL,'doubao-embedding-vision-251215'].includes(body?.model)||!Array.isArray(body.data)||body.data.length!==texts.length)throw Error('embedding_invalid_response');
   const vectors:number[][]=Array(texts.length),seen=new Set<number>();
   for(const item of body.data){
    if(!item||!Number.isInteger(item.index)||item.index<0||item.index>=texts.length||seen.has(item.index)||!validEmbedding(item.embedding))throw Error('embedding_invalid_response');
    seen.add(item.index);vectors[item.index]=item.embedding;
   }
   const tokens=body.usage?.prompt_tokens;
   const usage:EmbeddingUsage={provider:'volcano',model:body.model,profile:EMBEDDING_PROFILE,basis:'subscription',requests:1,inputTokens:Number.isSafeInteger(tokens)&&tokens>=0?tokens:null,cost:null,...(requestId?{requestId}:{})};
   return {vectors,usage};
  }catch(error){
   throw embeddingFailure(error,{parentSignal,timer,requestId});
  }
 }};
}
export function validEmbedding(value:unknown):value is number[]{
 return Array.isArray(value)&&value.length===EMBEDDING_DIMENSIONS&&value.every(n=>typeof n==='number'&&Number.isFinite(n))&&value.some(n=>n!==0);
}

/** The metered Vision API returns one vector per request. It is deliberately
 * separate from the Coding Plan batch protocol and credential configuration. */
export function createMeteredEmbeddingClient(target:{apiKey:string;model:string;timeoutMs:number},fetcher:typeof fetch=capacityFetch('volcano-embedding-metered',fetch,{waitMs:500})){
 return {async embed(texts:string[],parentSignal?:AbortSignal){
  if(texts.length!==1||!texts[0]?.trim()||texts[0].length>4000)throw new EmbeddingFailure('invalid_embedding_input','rejected');
  if(parentSignal?.aborted)throw new EmbeddingFailure('embedding_cancelled','rejected');
  const timer=AbortSignal.timeout(target.timeoutMs),signal=parentSignal?AbortSignal.any([parentSignal,timer]):timer;
  let requestId:string|undefined;
  try{
   const response=await fetcher('https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal',{method:'POST',redirect:'error',headers:{authorization:`Bearer ${target.apiKey}`,'content-type':'application/json'},body:JSON.stringify({model:target.model,input:[{type:'text',text:texts[0]}],dimensions:EMBEDDING_DIMENSIONS,encoding_format:'float'}),signal});
   const trace=response.headers.get('x-request-id');if(trace&&/^[\w.:-]{1,200}$/.test(trace))requestId=trace;
   if(!response.ok){await response.body?.cancel();throw new EmbeddingFailure(`embedding_http_${response.status}`,response.status>=500?'unknown':'rejected',requestId);}
   const reader=response.body?.getReader();if(!reader)throw Error('embedding_invalid_response');const chunks:Uint8Array[]=[];let size=0;
   try{while(true){signal.throwIfAborted();const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>100000)throw Error('embedding_response_too_large');chunks.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(![EMBEDDING_MODEL,'doubao-embedding-vision-251215'].includes(body?.model)||!validEmbedding(body.data?.embedding))throw Error('embedding_invalid_response');
   const tokens=body.usage?.prompt_tokens;if(!Number.isSafeInteger(tokens)||tokens<0)throw Error('embedding_invalid_usage');
   const usage:EmbeddingUsage={provider:'volcano',model:body.model,profile:EMBEDDING_PROFILE,basis:'rate_calculated',requests:1,inputTokens:tokens,cost:null,...(requestId?{requestId}:{})};
   return {vectors:[body.data.embedding as number[]],usage};
  }catch(error){throw embeddingFailure(error,{parentSignal,timer,requestId});}
 }};
}

function embeddingFailure(error:unknown,context:{parentSignal?:AbortSignal;timer:AbortSignal;requestId?:string}){
 if(error instanceof EmbeddingFailure)return error;
 if(error instanceof ProviderCapacityNotSent)return new EmbeddingFailure(error.code,'rejected');
 let code='embedding_network_error';
 if(error instanceof SyntaxError)code='embedding_invalid_json';
 if(error instanceof Error&&['embedding_invalid_response','embedding_response_too_large','embedding_invalid_usage'].includes(error.message))code=error.message;
 if(context.timer.aborted)code='embedding_timeout';
 if(context.parentSignal?.aborted)code='embedding_cancelled';
 return new EmbeddingFailure(code,'unknown',context.requestId);
}
