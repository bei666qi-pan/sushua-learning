import {languageInstruction} from '@/i18n/generation';
import {nativeSearchWire,normalizeResponseBody,normalizeResponseStream} from './response-wire';
import {assertEnergyActor} from '@/features/energy/server';
import {recordProviderRateLimit} from '../capacity/provider-metrics';
import {readRetryAfterMs} from '../capacity/retry';
import {capacityFetch,ProviderCapacityNotSent} from '../capacity/provider-fetch';
import {waitForCapacity} from '../capacity/wait';
import {providerEnvironment} from './provider-settings';
import {modelRoutingTargets,modelApiKey} from './model-routing-config';
import {ProviderCallFailure,ProviderCallNotSent,ProviderCapacityWait,canFallback} from './model-fallback';
import type {ModelExecutionOptions} from './model-execution';
import {providerHttpFailure,readProviderHttpFailure} from './provider-http-failure';
type Env=Readonly<Record<string,string|undefined>>;
/** Shared web transport. A started stream is never replayed; routing ends as
 * soon as response headers/content are accepted, before any UI deltas escape. */
export async function routedChatCompletion(input:{preserveSourceLanguage?:boolean;env:Env;body:Record<string,unknown>;timeoutMs:number;signal?:AbortSignal;fetcher?:typeof fetch;webSearch?:boolean;capacityWaitMs?:number;capacityPollMs?:number;executionOptions?:ModelExecutionOptions;validateResponse?:(value:unknown)=>void}){
 input.signal?.throwIfAborted();
 const env=input.env===process.env||input.env.DATA_DIR!==undefined?providerEnvironment(input.env):input.env;
 const targets=modelRoutingTargets(env);
 return waitForCapacity(async()=>{
 let sentFailure:unknown;
 for(const [index,target] of targets.entries()){
  input.signal?.throwIfAborted();await assertEnergyActor();const apiKey=modelApiKey(env,target.provider);
  if(!apiKey)throw new ProviderCallFailure('authentication');
  const timer=AbortSignal.timeout(input.timeoutMs),signal=input.signal?AbortSignal.any([input.signal,timer]):timer;
  try{
   const body:Record<string,unknown>={...input.body,model:target.model};
   if(!input.preserveSourceLanguage&&Array.isArray(body.messages))body.messages=body.messages.map(message=>message?.role==='system'&&typeof message.content==='string'?{...message,content:languageInstruction(message.content)}:message);
   if(target.provider==='minimax'){
    Object.assign(body,{reasoning_split:true,...(target.model.startsWith('MiniMax-M3')?{thinking:{type:'disabled'}}:{})});
    const tools=Array.isArray(body.tools)?body.tools as Array<{type?:string;function?:{name?:string}}>:[];
    const name=tools.length===1&&tools[0]?.type==='function'?tools[0].function?.name:undefined;
    if(typeof name==='string'&&name){body.tool_choice={type:'function',function:{name}};delete body.response_format;}
   }
   else if(target.provider==='mimo'){delete body.reasoning_split;body.thinking={type:'disabled'};if(body.tools)body.tool_choice='auto';if(body.max_tokens!==undefined){body.max_completion_tokens=body.max_tokens;delete body.max_tokens;}}
   else {
    delete body.reasoning_split;delete body.thinking;delete body.reasoning_effort;
    const execution=input.executionOptions;
    if(target.provider==='volcano'&&/^deepseek-v4[.-]1-flash(?:-|$)/i.test(target.model)&&execution&&execution.thinking!=='default'){
     body.thinking={type:execution.thinking};if(execution.thinking==='enabled')body.reasoning_effort=execution.effort;
    }
    if(body.max_completion_tokens!==undefined){body.max_tokens=body.max_completion_tokens;delete body.max_completion_tokens;}
   }
   const wire=input.webSearch?nativeSearchWire(target,body):{url:target.baseUrl+'/chat/completions',body,responses:false};
   let dispatchedAt=performance.now();
   let response=await (input.fetcher??capacityFetch(target.provider,fetch,{waitMs:0,onDispatch:()=>{dispatchedAt=performance.now();}}))(wire.url,{method:'POST',redirect:'error',headers:{'content-type':'application/json',...(target.provider==='mimo'?{'api-key':apiKey}:{authorization:`Bearer ${apiKey}`})},body:JSON.stringify(wire.body),signal});
   if(!response.ok)throw Object.assign(new ProviderCallFailure(await readProviderHttpFailure(response,target.provider)),{retryAfterMs:readRetryAfterMs(response.headers.get('retry-after'))});
   if(input.body.stream!==true||response.headers.get('content-type')?.includes('application/json')){
    const reader=response.body?.getReader();if(!reader)throw new ProviderCallFailure('invalid_output');let size=0;const chunks:Uint8Array[]=[];
    try{while(true){signal.throwIfAborted();const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>1024*1024)throw new ProviderCallFailure('invalid_output');chunks.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
    const bytes=Buffer.concat(chunks);let value;try{value=JSON.parse(bytes.toString());}catch{throw new ProviderCallFailure('invalid_output');}
    if(value?.error||value?.base_resp?.status_code){const code=providerHttpFailure(response.status,value,target.provider);if(code==='rate_limited'&&!input.fetcher)await recordProviderRateLimit(target.provider);throw new ProviderCallFailure(code);}
    try{input.validateResponse?.(wire.responses?normalizeResponseBody(value):value);}catch(error){console.warn(JSON.stringify({event:'model_response_rejected',provider:target.provider,model:target.model,code:error instanceof ProviderCallFailure?error.code:'invalid_output'}));throw error;}
    response=wire.responses?Response.json(normalizeResponseBody(value)):new Response(bytes,{status:response.status,headers:response.headers});
   }
   if(wire.responses&&input.body.stream===true&&response.headers.get('content-type')?.includes('text/event-stream'))response=normalizeResponseStream(response,signal);
   return {response:new Response(response.body,{status:response.status,headers:response.headers}),provider:target.provider,model:target.model,dispatchedAt};
  }catch(error){
   input.signal?.throwIfAborted();
   const failure=error instanceof ProviderCallFailure?error:error instanceof ProviderCapacityNotSent?(error.code==='capacity_site_full'?new ProviderCapacityWait():new ProviderCallNotSent('unavailable')):timer.aborted?new ProviderCallFailure('timeout'):error instanceof TypeError?new ProviderCallFailure('network'):error;
   if(!(failure instanceof ProviderCapacityWait))sentFailure??=failure;
   if(index<targets.length-1&&canFallback(failure,true))continue;
   throw failure instanceof ProviderCapacityWait?(sentFailure??failure):failure;
  }
 }
 throw new ProviderCallFailure('unavailable');
 },error=>error instanceof ProviderCapacityWait,{signal:input.signal,timeoutMs:input.capacityWaitMs??30000,pollMs:input.capacityPollMs});
}
