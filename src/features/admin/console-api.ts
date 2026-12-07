import {parseUsagePolicy} from '@/features/energy/usage-v2';
import {validAsrSelection} from '../ai/asr-config';
import {validOcrPolicy} from '../documents/enhanced-ocr/policy';
import {validModelExecutionUpdate} from '../ai/model-execution';
import {parseEmbeddingConfig} from '@/features/ai/embedding-policy';
import {parseEnergyConfig} from '@/features/energy/model';
import type {ReportReadOptions} from '../analytics/console-analytics';
/** Browser-facing boundary. Legacy service tokens are never accepted here. */
export type ConsoleQuery={days:number;page:number;state:string;type:string;window?:string;includeInternal?:boolean;region?:string;metric?:string;retentionDay?:number;asOf?:string};
export type ConsoleDependencies={origin:string;verify:(token:string)=>Promise<boolean>;read:(path:string[],query:ConsoleQuery,options:ReportReadOptions)=>Promise<unknown>;write:(path:string[],body:Record<string,unknown>)=>Promise<unknown>};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function consoleResponse(data:unknown,state='ready',status=200,source='sushua'){
 const stamp=data&&typeof data==='object'&&'asOf' in data&&typeof data.asOf==='string'?data.asOf:new Date().toISOString();
 return Response.json({data,state,source,asOf:stamp,timeZone:'Asia/Shanghai'},{status,headers:{'cache-control':'no-store','pragma':'no-cache'}});
}
async function readBody(request:Request){
 const reader=request.body?.getReader();if(!reader)throw Error('invalid_request');let size=0;const chunks:Uint8Array[]=[];
 let timer:ReturnType<typeof setTimeout>|undefined;
 const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{void reader.cancel().catch(()=>{});reject(Error('invalid_request'));},5000);});
 try{while(true){const part=await Promise.race([reader.read(),timeout]);if(part.done)break;size+=part.value.length;if(size>16384)throw Error('invalid_request');chunks.push(part.value);}const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_request');return value as Record<string,unknown>;}
 finally{clearTimeout(timer);void reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createConsoleHandler(input:ConsoleDependencies){
 return async(request:Request,path:string[])=>{
  const fail=(status:number,state:string)=>consoleResponse(null,state,status);
  const cookies=(request.headers.get('cookie')??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('__Host-sushua-admin='));
  if(cookies.length!==1)return fail(401,'unauthorized');const token=cookies[0].slice('__Host-sushua-admin='.length);if(!/^[a-f0-9]{64}$/.test(token))return fail(401,'unauthorized');
  try{if(!await input.verify(token))return fail(401,'unauthorized');}catch{return fail(503,'unavailable');}
  if(['cross-site','same-site'].includes(request.headers.get('sec-fetch-site')??''))return fail(403,'forbidden');
  const givenOrigin=request.headers.get('origin');if(givenOrigin&&givenOrigin!==input.origin)return fail(403,'forbidden');
  try{
   if(request.method==='GET'){
    const people=path[0]==='growth'&&path[1]==='people';
    if(!['dashboard','business','queue','session','overview','growth','tasks','materials','learning','costs','feedback','system','audit','ai','settings','config-history','budgets','providers','presence','user-activity','accuracy','energy','energy-usage','embedding','model-execution','document-ocr'].includes(path[0])||path.length>2||path.length===2&&!people&&(!['tasks','materials','business'].includes(path[0])||!uuid.test(path[1])))return fail(404,'not_found');
    const q=new URL(request.url).searchParams;
    if([...q.keys()].some(k=>![...['days','page','state','type'],...(path[0]==='presence'?['region']:[]),...(path[0]==='queue'?['window']:[]),...(path[0]==='growth'?(people?['metric','retentionDay','asOf']:['includeInternal']):[])].includes(k)||q.getAll(k).length!==1))return fail(400,'invalid_request');
    const region=q.get('region')??'all';if(path[0]==='presence'&&!['all','domestic','overseas','unknown'].includes(region))return fail(400,'invalid_request');
    const includeInternal=q.get('includeInternal')??'0';if(path[0]==='growth'&&!['0','1'].includes(includeInternal))return fail(400,'invalid_request');
    const window=q.get('window')??'1h';if(path[0]==='queue'&&!['1h','24h','7d'].includes(window))return fail(400,'invalid_request');
    const days=Number(q.get('days')??7),page=Number(q.get('page')??1),state=q.get('state')??'',type=q.get('type')??'';
    const metric=q.get('metric')??'learning',retentionDay=Number(q.get('retentionDay')??7),asOf=q.get('asOf')??'';
    if(people&&(!['learning','new','returning','readers','practice','retained','eligible'].includes(metric)||![1,7,30].includes(retentionDay)||state||type||asOf.length!==24||!Number.isFinite(Date.parse(asOf))||new Date(asOf).toISOString()!==asOf||Date.parse(asOf)>Date.now()||Date.parse(asOf)<Date.now()-366*86400000))return fail(400,'invalid_request');
    if(![1,7,30,90].includes(days)||!/^\d+$/.test(q.get('page')??'1')||!Number.isInteger(page)||page<1||page>5000||!/^[a-z_]{0,40}$/.test(state)||!/^[a-zA-Z0-9./_-]{0,80}$/.test(type))return fail(400,'invalid_request');
    if(path[0]==='presence'&&!['','online','recent','all','offline','lookup','internal'].includes(state))return fail(400,'invalid_request');
    if(path[0]==='user-activity'&&(!/^u[1-9][0-9]{0,18}$/.test(type)||state))return fail(400,'invalid_request');
   if(path[0]==='energy'&&(state||type&&!/^u[1-9][0-9]{0,18}$/.test(type)))return fail(400,'invalid_request');
    if(path[0]==='accuracy'&&(state||type||page!==1))return fail(400,'invalid_request');
    if(path[0]==='business'){
     const allowedTypes=path.length===2?['preparation','course','flashcards','document','link']:['','materials','material','questions','courses','flashcards','note','recording','audio','chat','link'];
     if(!allowedTypes.includes(type)||!['','complete','partial','failed','running','queued','paused','active','cancelled','unknown'].includes(state))return fail(400,'invalid_request');
    }
    if(path[0]==='session')return consoleResponse({name:'管理员'});
    const fresh=request.headers.get('x-console-refresh')==='1';
    return consoleResponse(await input.read(path,{days,page,state,type,...(path[0]==='presence'?{region}:{}),...(path[0]==='queue'?{window}:{}),...(path[0]==='growth'&&!people?{includeInternal:includeInternal==='1'}:{}),...(people?{metric,retentionDay,asOf}:{})},{fresh}));
   }
   if(!['POST','PATCH','PUT'].includes(request.method))return fail(405,'method_not_allowed');
   if(givenOrigin!==input.origin)return fail(403,'forbidden');
   if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return fail(415,'invalid_request');
   const body=await readBody(request);let valid=false;
   if(path[0]==='document-ocr'&&path.length===1&&request.method==='PUT')valid=validOcrPolicy(body);
   if(path[0]==='model-execution'&&path.length===1&&request.method==='PUT')valid=validModelExecutionUpdate(body);
   if(path[0]==='embedding'&&path.length===1&&request.method==='PUT'){try{parseEmbeddingConfig(body.config);valid=Object.keys(body).sort().join(',')==='apiKey,config,version'&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&typeof body.apiKey==='string'&&body.apiKey.length<=4096&&!/[\s\x00-\x1f\x7f]/.test(body.apiKey);}catch{valid=false;}}
   if(path[0]==='embedding'&&path[1]==='retry'&&path.length===2&&request.method==='POST')valid=Object.keys(body).length===0;
   if(path[0]==='energy-usage'&&path.length===1&&request.method==='PUT'){try{parseUsagePolicy(body.config);valid=Object.keys(body).sort().join(',')==='config,enabled,key,reason,version'&&typeof body.enabled==='boolean'&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&typeof body.key==='string'&&uuid.test(body.key)&&typeof body.reason==='string'&&body.reason.trim().length>0&&body.reason.length<=500;}catch{valid=false;}}
   if(path[0]==='energy'&&path.length===1&&request.method==='PUT'){try{parseEnergyConfig(body.config);valid=Object.keys(body).sort().join(',')==='config,key,reason,unlimited,version'&&typeof body.unlimited==='boolean'&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&typeof body.key==='string'&&uuid.test(body.key)&&typeof body.reason==='string'&&body.reason.trim().length>0&&body.reason.length<=500;}catch{valid=false;}}
   if(path[0]==='observation-label'&&path.length===1&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='internal,key,reason,ref,version'&&typeof body.ref==='string'&&/^u[1-9][0-9]{0,18}$/.test(body.ref)&&typeof body.internal==='boolean'&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&typeof body.key==='string'&&uuid.test(body.key)&&typeof body.reason==='string'&&body.reason.trim().length>0&&body.reason.length<=500;
   if(['energy-account','account-access'].includes(path[0])&&path.length===1&&request.method==='PUT'){const base=typeof body.ref==='string'&&/^u[1-9][0-9]{0,18}$/.test(body.ref)&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&typeof body.key==='string'&&uuid.test(body.key)&&typeof body.reason==='string'&&body.reason.trim().length>0&&body.reason.length<=500;valid=base&&(path[0]==='account-access'?Object.keys(body).sort().join(',')==='banned,key,reason,ref,version'&&typeof body.banned==='boolean':Object.keys(body).sort().join(',')==='capacity,delta,key,reason,recoverySeconds,ref,version'&&Number.isSafeInteger(body.delta)&&Math.abs(Number(body.delta))<=1000000&&(body.capacity===null||Number.isInteger(body.capacity)&&Number(body.capacity)>0&&Number(body.capacity)<=1000000)&&(body.recoverySeconds===null||Number.isInteger(body.recoverySeconds)&&Number(body.recoverySeconds)>0&&Number(body.recoverySeconds)<=86400));}
   if(path[0]==='feedback'&&path.length===2&&uuid.test(path[1])&&request.method==='PATCH')valid=Object.keys(body).sort().join(',')==='issue,note,status,version'&&['pending','processing','resolved'].includes(String(body.status))&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&typeof body.note==='string'&&body.note.length<=2000&&typeof body.issue==='string'&&body.issue.length<=200;
   if(path[0]==='tasks'&&path.length===3&&path[2]==='retry'&&uuid.test(path[1])&&request.method==='POST')valid=Object.keys(body).join(',')==='key'&&typeof body.key==='string'&&uuid.test(body.key);
   if(path[0]==='ai'&&path.length===1&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='config,version'&&Number.isSafeInteger(body.version)&&Number(body.version)>=0;
   if(path[0]==='ai'&&path[1]==='probe'&&path.length===2&&request.method==='POST')valid=Object.keys(body).join(',')==='provider'&&['mimo','minimax','deepseek','volcano'].includes(String(body.provider));
   if(path[0]==='ai'&&path[1]==='restore'&&path.length===2&&request.method==='POST')valid=Object.keys(body).sort().join(',')==='revision,version'&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&Number.isSafeInteger(body.revision)&&Number(body.revision)>0;
   if(path[0]==='budgets'&&path.length===1&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='limitCost,scope,version'&&['site','learner','guest','function','task'].includes(String(body.scope))&&typeof body.limitCost==='number'&&Number.isFinite(body.limitCost)&&body.limitCost>=0&&body.limitCost<=100000&&Number.isSafeInteger(body.version)&&Number(body.version)>=0;
   if(path[0]==='parse-budgets'&&path.length===1&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='maxCostPerDay,maxPagesPerDay,scope,version'&&['site','learner','guest'].includes(String(body.scope))&&Number.isInteger(body.maxPagesPerDay)&&Number(body.maxPagesPerDay)>=0&&Number(body.maxPagesPerDay)<=1000000&&typeof body.maxCostPerDay==='number'&&Number.isFinite(body.maxCostPerDay)&&body.maxCostPerDay>=0&&body.maxCostPerDay<=100000&&Number.isSafeInteger(body.version)&&Number(body.version)>=0;
   if(path[0]==='parse-pricing'&&path.length===1&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='pricePerPage,product,provider,version'&&body.provider==='baidu-ocr'&&body.product==='general-basic'&&typeof body.pricePerPage==='number'&&Number.isFinite(body.pricePerPage)&&body.pricePerPage>=0&&body.pricePerPage<=1000&&Number.isSafeInteger(body.version)&&Number(body.version)>=0;
   if(path[0]==='providers'&&path.length===1&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='apiKey,baseUrl,model,provider,version'&&['mimo','minimax','deepseek','volcano'].includes(String(body.provider))&&Number.isSafeInteger(body.version)&&Number(body.version)>=0&&typeof body.apiKey==='string'&&body.apiKey.length<=4096&&typeof body.baseUrl==='string'&&typeof body.model==='string';
   if(path[0]==='providers'&&path[1]==='routing'&&path.length===2&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='fallback,primary,version'&&['mimo','minimax','volcano'].includes(String(body.primary))&&['mimo','minimax','volcano'].includes(String(body.fallback))&&body.primary!==body.fallback&&Number.isSafeInteger(body.version)&&Number(body.version)>=0;
   if(path[0]==='providers'&&path[1]==='asr'&&path.length===2&&request.method==='PUT')valid=validAsrSelection(body);
   if(path[0]==='settings'&&path.length===1&&request.method==='PUT')valid=Object.keys(body).sort().join(',')==='analyticsEnabled,version'&&typeof body.analyticsEnabled==='boolean'&&Number.isSafeInteger(body.version)&&Number(body.version)>=0;
   if(!valid)return fail(400,'invalid_request');
   return consoleResponse(await input.write(path,body));
  }catch(error){const message=error instanceof Error?error.message:'';
   if(message==='not_configured')return fail(503,'not_connected');
   if(/conflict|not_failed|retry_blocked/.test(message))return fail(409,'conflict');
   if(message.includes('not_found'))return fail(404,'not_found');
   if(message.startsWith('invalid'))return fail(400,'invalid_request');
   return fail(503,'unavailable');
  }
 };
}
