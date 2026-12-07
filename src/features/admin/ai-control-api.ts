import {providerEnvironment} from '../ai/provider-settings';
import {timingSafeEqual} from 'node:crypto';
import {AI_FEATURES,createAiControlStore,parseAiControls} from '../ai/ai-control';
import {parseModelTarget} from '../ai/model-routing-config';
type Environment=Readonly<Record<string,string|undefined>>;
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store','pragma':'no-cache'}});
const providers=['mimo','deepseek','minimax','volcano'] as const;
type Provider=typeof providers[number];
function target(env:Environment,provider:Provider){
 if(provider==='deepseek'){
  const baseUrl=(env.DEEPSEEK_BASE_URL||'https://api.deepseek.com').replace(/\/$/,'');
  if(!['https://api.deepseek.com','https://api.deepseek.com/v1'].includes(baseUrl))throw Error('invalid_endpoint');
  return {provider,baseUrl,model:env.DEEPSEEK_MODEL||'deepseek-v4-flash'};
 }
 return parseModelTarget({provider,baseUrl:env[provider.toUpperCase()+'_BASE_URL']??{mimo:'https://token-plan-cn.xiaomimimo.com/v1',minimax:'https://api.minimax.cn/v1',volcano:'https://ark.cn-beijing.volces.com/api/v3'}[provider],model:env[provider.toUpperCase()+'_MODEL']??{mimo:'mimo-v2.6-pro',minimax:'MiniMax-M3',volcano:''}[provider]},provider);
}
async function boundedJson(stream:ReadableStream<Uint8Array>|null,limit:number,signal:AbortSignal){
 if(!stream)throw Error('invalid_request');const reader=stream.getReader();let size=0;const chunks:Uint8Array[]=[];
 const cancel=()=>{void reader.cancel().catch(()=>undefined);};signal.addEventListener('abort',cancel,{once:true});
 try{while(true){signal.throwIfAborted();const part=await reader.read();signal.throwIfAborted();if(part.done)break;size+=part.value.length;if(size>limit)throw Error('body_too_large');chunks.push(part.value);}const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return JSON.parse(new TextDecoder().decode(bytes));}
 finally{signal.removeEventListener('abort',cancel);void reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
export function createAiControlApi(input:{env:Environment;store?:{read():unknown;save(version:number,config:unknown):unknown};fetcher?:typeof fetch}){
 const store=input.store??createAiControlStore();let busy=false;let lastProbe=0;
 return async(request:Request)=>{
  const expected=Buffer.from(input.env.ADMIN_TOKEN??''),given=Buffer.from(request.headers.get('x-admin-token')??'');
  if(!expected.length||given.length!==expected.length||!timingSafeEqual(expected,given))return reply({error:'unauthorized'},401);
  if(!['GET','PUT','POST'].includes(request.method))return reply({error:'method_not_allowed'},405);
  try{
   const env=input.env===process.env||input.env.DATA_DIR!==undefined?providerEnvironment(input.env):input.env;
   if(request.method==='GET')return reply({data:{...store.read() as object,features:AI_FEATURES,providers:providers.map(provider=>{
    const configured=!!env[`${provider.toUpperCase()}_API_KEY`]?.trim();
    try{return {...target(env,provider),configured};}catch{return {provider,configured,model:'',baseUrl:'',configurationError:true};}
   })}});
   const body=await boundedJson(request.body,16384,AbortSignal.timeout(5000));
   if(request.method==='PUT'){
    if(!body||Object.keys(body).sort().join(',')!=='config,version')return reply({error:'invalid_request'},400);
    return reply({data:store.save(body.version,parseAiControls(body.config))});
   }
   if(!body||Object.keys(body).join(',')!=='provider'||!providers.includes(body.provider))return reply({error:'invalid_request'},400);
   const provider=body.provider as Provider;const apiKey=env[`${provider.toUpperCase()}_API_KEY`]?.trim();
   if(!apiKey)return reply({data:{status:'not_configured'}});
   let destination;try{destination=target(env,provider);}catch{return reply({data:{status:'invalid_configuration'}});}
   if(busy||Date.now()-lastProbe<3000)return reply({error:'rate_limited'},429);
   busy=true;lastProbe=Date.now();const start=performance.now();let status='network';const signal=AbortSignal.timeout(15000);
   try{
    const res=await (input.fetcher??fetch)(`${destination.baseUrl}/chat/completions`,{method:'POST',redirect:'error',headers:{'content-type':'application/json',...(provider==='mimo'?{'api-key':apiKey}:{authorization:`Bearer ${apiKey}`})},body:JSON.stringify({model:destination.model,messages:[{role:'user',content:'Reply with OK only.'}],max_tokens:1024,stream:false,...(provider==='mimo'?{thinking:{type:'disabled'}}:provider==='minimax'?{reasoning_split:true,thinking:{type:'disabled'}}:{})}),signal});
    if(!res.ok){status=res.status===401||res.status===403?'authentication':res.status===429?'rate_limited':res.status>=500?'unavailable':'rejected';await res.body?.cancel();}
    else {const result=await boundedJson(res.body,65536,signal);const choice=result.choices?.[0];status=(!result.base_resp?.status_code&&typeof choice?.message?.content==='string'&&choice.message.content.trim()&&choice.finish_reason==='stop')?'connected':'invalid_response';}
   }catch(error){status=signal.aborted?'timeout':error instanceof SyntaxError||(error instanceof Error&&error.message==='body_too_large')?'invalid_response':'network';}finally{busy=false;}
   return reply({data:{status,provider,model:destination.model,latencyMs:Math.round(performance.now()-start),testedAt:new Date().toISOString(),scope:'text'}});
  }catch(error){const code=error instanceof Error?error.message:'';return reply({error:code==='ai_version_conflict'?code:code==='body_too_large'?code:code.startsWith('invalid')||error instanceof SyntaxError?'invalid_request':'unavailable'},code==='ai_version_conflict'?409:code==='body_too_large'?413:code.startsWith('invalid')||error instanceof SyntaxError?400:503);}
 };
}
