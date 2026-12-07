import {loadSections,reportRange} from './dashboard-report';
import {queueRuntime,type QueueData} from '../capacity/queue-report';
import {createProviderSettings,providerEnvironment,sealProviderSecret} from '../ai/provider-settings';
import {parseModelRoutingConfig,parseModelTarget,configuredModelTarget,type RoutingProvider} from '../ai/model-routing-config';
import {assertTutorBudgetReadiness} from '../ai/tutor-budget-readiness';
import {Pool} from 'pg';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {v7 as uuidv7} from 'uuid';
import {createConsoleHandler,type ConsoleQuery} from './console-api';
import {dispatchAdminRequest,verifyAdminConsoleSession} from './server';
import {createAiControlStore,parseAiControls} from '../ai/ai-control';
import {createAiControlApi} from './ai-control-api';
import {createReportCache,type ReportReadOptions} from '../analytics/console-analytics';
import {readUmami,readNetdata} from './console-integrations';
import {grafanaEmbedPath} from './observability-metrics';
import {parseJobEnvelope} from '@sushua/job-contracts';
import {courseLoopIndicators,parsePilotExclusions,type CourseLoopCounts} from '../analytics/course-loop-report';
const pools=new Map<string,Pool>(),cache=createReportCache();
function pool(write=false){const key=write?'ADMIN_WRITE_DATABASE_URL':'ADMIN_ANALYTICS_DATABASE_URL';if(!process.env[key])throw Error('not_configured');let p=pools.get(key);if(!p){p=new Pool({connectionString:process.env[key],max:2,connectionTimeoutMillis:5000,statement_timeout:5000});p.on('error',()=>console.error('console_database_unavailable'));pools.set(key,p);}return p;}
export async function consoleRead(kind:string,q:ConsoleQuery,id?:string){
 if(kind==='presence')return (await pool().query('SELECT admin_presence_region_v1($1,$2,$3,$4,$5) AS data',[q.state,q.page,q.type,q.days,q.region??'all'])).rows[0].data;
 if(kind==='costs'){const range=reportRange(q.days);return (await pool().query("SELECT console_api_costs_v1($1,$2) || jsonb_build_object('issues',console_api_cost_issues_v1($1,$2,$3)) AS data",[range.from,range.to,q.page])).rows[0].data;}
 const data=(await pool().query('SELECT console_read_v1($1,$2,$3,$4,$5,$6) AS data',[kind,q.days,q.page,q.state,q.type,id??null])).rows[0].data;

 return {...data,asOf:data.asOf??new Date().toISOString()};
}
function legacyCosts(days:number){const file=join(process.env.DATA_DIR??join(process.cwd(),'data'),'sushua.db');if(!existsSync(file))return {state:'not_connected'};let db:DatabaseSync|undefined;try{db=new DatabaseSync(file,{readOnly:true});const now=Date.now(),end=new Date(now+28800000).toISOString().slice(0,13).replace('T','-'),start=new Date(now+28800000-(days-1)*86400000).toISOString().slice(0,10)+'-00';const row=db.prepare('SELECT count(*) AS samples,sum(cost_fen)/100.0 AS cost,sum(calls) AS calls FROM usage_log WHERE hour_bucket>=? AND hour_bucket<=?').get(start,end);const hasReceipts=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='model_usage_receipts'").get();const unpriced=hasReceipts?db.prepare("SELECT count(*) AS count FROM model_usage_receipts WHERE hour_bucket>=? AND hour_bucket<=? AND basis='unpriced'").get(start,end):undefined;return {state:'ready',...row,basis:'estimated',unpricedCalls:unpriced?.count??0,source:'legacy_sqlite',from:start,asOf:new Date().toISOString()};}catch{return {state:'unavailable'};}finally{db?.close();}}

let aiApi:ReturnType<typeof createAiControlApi>|undefined;
async function aiRequest(method:string,body?:unknown){
 aiApi??=createAiControlApi({env:process.env});const r=await aiApi(new Request('http://internal/api/admin/ai',{method,headers:{'content-type':'application/json','x-admin-token':process.env.ADMIN_TOKEN??''},body:body===undefined?undefined:JSON.stringify(body)}));const value=await r.json();if(!r.ok)throw Error(value.error??'unavailable');return value.data;
}
async function read(path:string[],q:ConsoleQuery,options:ReportReadOptions={}):Promise<unknown>{
 if(path[0]==='growth'&&path[1]==='people')return (await pool().query('SELECT console_engagement_people_v1($1,$2,$3,$4,$5) AS data',[q.days,q.metric,q.retentionDay,q.asOf,q.page])).rows[0].data;
 if(path[0]==='business')return cache.read('business:'+JSON.stringify([q,path[1]]),async()=>(await pool().query('SELECT console_business_v2($1,$2,$3,$4,$5) AS data',[q.days,q.page,q.state,q.type,path[1]??null])).rows[0].data,60000,options);
 if(path[0]==='dashboard')return cache.read('dashboard:'+q.days,async()=>{
  const range=reportRange(q.days);
  const query=async(fn:string,from=range.from,to=range.to)=>(await pool().query(`SELECT ${fn}($1,$2) AS data`,[from,to])).rows[0].data;
  const sections=await loadSections({
   engagement:async()=>(await pool().query('SELECT console_engagement_v1($1,$2,$3,$4,false) AS data',[range.from,range.to,range.previousFrom,range.previousTo])).rows[0].data,
   conversion:async()=>{
    const traffic=await readUmami(q.days,options);
    if(traffic.conversionFunnelState!=='ready')throw Error(traffic.conversionFunnelState==='not_connected'?'not_configured':'integration_unavailable');
    return {conversionFunnels:traffic.conversionFunnels,conversionFunnelState:traffic.conversionFunnelState,asOf:traffic.asOf};
   },
   coverage:async()=>(await pool().query('SELECT console_coverage_v2() AS data')).rows[0].data,
   learning:()=>query('console_learning_v2'),
   previousLearning:()=>query('console_learning_v2',range.previousFrom,range.previousTo),
   business:async()=>(await pool().query("SELECT console_business_v2($1,1,'','',NULL) AS data",[q.days])).rows[0].data,
   previousBusiness:()=>query('console_business_previous_v2',range.previousFrom,range.previousTo),
   costs:async()=>{const [estimate,budget]=await Promise.all([query('console_api_costs_v1'),query('console_costs_v2')]);return {...estimate,budgetRecorded:budget.recorded,budgetReserved:budget.reserved};},
   previousCosts:()=>query('console_api_costs_v1',range.previousFrom,range.previousTo),
   attention:async()=>(await pool().query('SELECT console_attention_v2() AS data')).rows[0].data,
  });
  return {range,...sections,asOf:range.to,timeZone:'Asia/Shanghai'};
 },60000,options);
 if(path[0]==='queue'){const data=(await pool().query('SELECT console_queue_v1($1,$2) AS data',[q.window??'1h',q.type])).rows[0].data;return {...data,runtime:await queueRuntime(data as QueueData)};}
 if(path[0]==='energy-usage')return (await pool().query('SELECT console_energy_usage_read_v2() AS data')).rows[0].data;
 if(path[0]==='energy')return (await pool().query('SELECT console_energy_read_v1($1,$2) AS data',[q.type,q.page])).rows[0].data;
 if(path[0]==='embedding')return (await pool().query('SELECT console_embedding_read_v1() AS data')).rows[0].data;
 if(path[0]==='document-ocr')return (await pool().query('SELECT console_document_ocr_read_v1() AS data')).rows[0].data;
 if(path[0]==='model-execution'){const data=(await pool().query('SELECT console_model_execution_read_v1() AS data')).rows[0].data;const controls=createAiControlStore().read().config;return {...data,items:data.items.map((p:{taskType:string})=>({...p,featureMaxOutputTokens:controls.features[p.taskType as keyof typeof controls.features]?.maxOutputTokens}))};}
 if(path[0]==='providers')return createProviderSettings().read();
 if(path[0]==='ai')return aiRequest('GET');
 if(path[0]==='config-history')return {items:createAiControlStore().history()};
 if(path[0]==='growth'){
  const range=reportRange(q.days);
  const [traffic,learning,activation,courseLoop,engagement]=await Promise.allSettled([readUmami(q.days,options),(async()=>({stay:(await pool().query('SELECT admin_learning_stay_v2($1,$2) AS data',[q.days,q.includeInternal===true])).rows[0].data}))(),(async()=>(await pool().query('SELECT console_growth_activation_v1($1,$2) AS data',[q.days,q.includeInternal===true])).rows[0].data)(),cache.read('course-loop:'+q.days+':'+Boolean(q.includeInternal),async()=>{
   const range=reportRange(q.days),excluded=q.includeInternal?[]:parsePilotExclusions(process.env.COURSE_PILOT_EXCLUDED_LEARNERS);
   if(!q.includeInternal){const rows=(await pool().query('SELECT id FROM console_growth_exclusions_v1()')).rows;excluded.push(...rows.map((r:{id:string})=>r.id));}
   const data=(await pool().query('SELECT console_course_loop_v1($1,$2,$3::uuid[]) AS data',[range.from,range.to,excluded])).rows[0].data;
   return {...data,...courseLoopIndicators(data as CourseLoopCounts)};
  },60000,options),(async()=>(await pool().query('SELECT console_engagement_v1($1,$2,$3,$4,$5) AS data',[range.from,range.to,range.previousFrom,range.previousTo,q.includeInternal===true])).rows[0].data)()]);
  return {engagement:engagement.status==='fulfilled'?{state:'ready',data:engagement.value}:{state:'unavailable',data:null},activation:activation.status==='fulfilled'?{state:'ready',data:activation.value}:{state:'unavailable',data:null},traffic:traffic.status==='fulfilled'?{state:'ready',data:traffic.value}:{state:traffic.reason?.message==='not_configured'?'not_connected':'unavailable',data:null},learning:learning.status==='fulfilled'?{state:'ready',data:learning.value}:{state:'unavailable',data:null},courseLoop:courseLoop.status==='fulfilled'?{state:'ready',data:courseLoop.value}:{state:'unavailable',data:null}};
 }
 if(path[0]==='system'){
  const grafanaPath=process.env.GRAFANA_URL?'/admin/monitoring/d/sushua-health':'';
  const [netdata,overview,analytics,presence]=await Promise.allSettled([readNetdata(options),consoleRead('overview',{...q,days:q.days||1}),readUmami(q.days||1,options),consoleRead('presence',{...q,state:q.state||'online'})]);
  const ready=(p:PromiseSettledResult<unknown>,fallback='unavailable')=>p.status==='fulfilled'?{state:'ready',data:p.value}:{state:p.reason?.message==='not_configured'?'not_connected':fallback,data:null};
  return {analytics:{state:analytics.status==='fulfilled'?'ready':analytics.reason?.message==='not_configured'?'not_connected':'unavailable',asOf:analytics.status==='fulfilled'?analytics.value.asOf:null},traffic:ready(analytics),monitoring:ready(netdata),presence:presence.status==='fulfilled'?presence.value:null,stay:overview.status==='fulfilled'?overview.value.stay??null:null,pendingJobs:overview.status==='fulfilled'?overview.value.pendingJobs:null,grafanaPath,grafanaEmbed:grafanaEmbedPath(grafanaPath),asOf:new Date().toISOString()};
 }
 if(path[0]==='user-activity')return (await pool().query('SELECT console_user_activity_v1($1,$2,$3) AS data',[q.type,q.days,q.page])).rows[0].data;
 if(path[0]==='accuracy')return (await pool().query('SELECT console_accuracy_v1($1) AS data',[q.days])).rows[0].data;
 if(path[0]==='presence')return consoleRead('presence',q);
 if(path[0]==='costs')return cache.read('costs:'+q.days,async()=>({...await consoleRead('costs',q),legacy:legacyCosts(q.days)}),60000,options);
 if(['overview','learning'].includes(path[0]))return cache.read(path.join('/')+JSON.stringify(q),()=>consoleRead(path[0],q,path[1]),path[0]==='learning'?300000:60000,options);
 return consoleRead(path[0],q,path[1]);
}
async function write(path:string[],b:Record<string,unknown>){
 let data:unknown;
 if(path[0]==='observation-label')data=(await pool(true).query('SELECT console_observation_label_save_v1($1,$2,$3,$4,$5) AS data',[b.ref,b.version,b.internal,b.key,b.reason])).rows[0].data;
 else if(path[0]==='document-ocr')data=(await pool(true).query('SELECT console_document_ocr_save_v1($1::jsonb) AS data',[JSON.stringify(b)])).rows[0].data;
 else if(path[0]==='model-execution')data=(await pool(true).query('SELECT console_model_execution_save_v1($1::jsonb) AS data',[JSON.stringify(b)])).rows[0].data;
 else if(path[0]==='embedding'){if(path[1]==='retry')data={count:(await pool(true).query('SELECT console_embedding_retry_v1() AS count')).rows[0].count};else data=(await pool(true).query('SELECT console_embedding_save_v1($1,$2::jsonb,$3::jsonb) AS data',[b.version,JSON.stringify(b.config),b.apiKey?JSON.stringify(sealProviderSecret(String(b.apiKey))):null])).rows[0].data;}
 else if(path[0]==='energy-usage')data=(await pool(true).query('SELECT console_energy_usage_save_v2($1,$2::jsonb,$3,$4,$5) AS data',[b.version,JSON.stringify(b.config),b.enabled,b.key,b.reason])).rows[0].data;
 else if(path[0]==='energy')data=(await pool(true).query('SELECT console_energy_save_v1($1,$2::jsonb,$3,$4,$5) AS data',[b.version,JSON.stringify(b.config),b.unlimited,b.key,b.reason])).rows[0].data;
 else if(path[0]==='energy-account')data=(await pool(true).query('SELECT console_energy_account_v1($1,$2,$3,$4,$5,$6,$7) AS data',[b.ref,b.version,b.delta,b.capacity,b.recoverySeconds,b.key,b.reason])).rows[0].data;
 else if(path[0]==='account-access')data=(await pool(true).query('SELECT console_account_access_v1($1,$2,$3,$4,$5) AS data',[b.ref,b.version,b.banned,b.key,b.reason])).rows[0].data;
 else if(path[0]==='providers'){
  const env=providerEnvironment(process.env);
  if(path[1]==='asr')data=createProviderSettings().selectAsr(b);
  else if(path[1]==='routing'){
   const routing={primary:configuredModelTarget(env,b.primary as RoutingProvider),fallback:configuredModelTarget(env,b.fallback as RoutingProvider)};
   await assertTutorBudgetReadiness(pool(true),{...env,AI_MODEL_ROUTING_JSON:JSON.stringify(routing)});
   data=createProviderSettings().select(b);
  }else{
   if(['mimo','minimax','volcano'].includes(String(b.provider))&&env.AI_MODEL_ROUTING_JSON){
    const routing=parseModelRoutingConfig(JSON.parse(env.AI_MODEL_ROUTING_JSON));
    const target=parseModelTarget({provider:b.provider,baseUrl:b.baseUrl,model:b.model},b.provider as RoutingProvider);
    const candidate={primary:routing.primary.provider===b.provider?target:routing.primary,fallback:routing.fallback.provider===b.provider?target:routing.fallback};
    const prefix=String(b.provider).toUpperCase();
    await assertTutorBudgetReadiness(pool(true),{...env,[prefix+'_MODEL']:target.model,[prefix+'_BASE_URL']:target.baseUrl,AI_MODEL_ROUTING_JSON:JSON.stringify(candidate)});
   }
   data=createProviderSettings().save(b);
  }
 }
 else if(path[0]==='feedback')data=(await pool(true).query('SELECT console_feedback_v1($1,$2,$3,$4,$5) AS data',[path[1],b.version,b.status,b.note,b.issue])).rows[0].data;
 else if(path[0]==='settings')data=(await pool(true).query('SELECT console_settings_v1($1,$2) AS data',[b.version,b.analyticsEnabled])).rows[0].data;
 else if(path[0]==='budgets')data=(await pool(true).query('SELECT console_budget_v1($1,$2,$3) AS data',[b.scope,b.limitCost,b.version])).rows[0].data;
 else if(path[0]==='parse-budgets')data=(await pool(true).query('SELECT console_parse_budget_v1($1,$2,$3,$4) AS data',[b.scope,b.maxPagesPerDay,b.maxCostPerDay,b.version])).rows[0].data;
 else if(path[0]==='parse-pricing')data=(await pool(true).query('SELECT console_parse_pricing_v1($1,$2,$3,$4) AS data',[b.provider,b.product,b.pricePerPage,b.version])).rows[0].data;
 else if(path[0]==='ai'){
  if(path[1]==='probe')return aiRequest('POST',b);
  if(path[1]==='restore'){const row=createAiControlStore().history().find(r=>r.version===b.revision);if(!row)throw Error('config_not_found');data=await aiRequest('PUT',{version:b.version,config:row.config});}
  else data=await aiRequest('PUT',{version:b.version,config:parseAiControls(b.config)});
 }else if(path[0]==='tasks'){
  const j=(await pool(true).query('SELECT console_retry_v1($1,$2,$3) AS data',[path[1],b.key,uuidv7()])).rows[0].data;
  const job=parseJobEnvelope({schemaVersion:j.schema_version,id:j.id,type:j.type,workspaceId:j.workspace_id,learnerId:j.learner_id,resourceId:j.resource_id,idempotencyKey:j.idempotency_key,traceId:j.trace_id,requestedAt:new Date(j.requested_at).toISOString(),priority:j.priority,budget:j.budget});
  if(j.state==='queued'){const {getJobDispatcherServer}=await import('../jobs/dispatcher-server');await getJobDispatcherServer().dispatch(job);}
  data={jobId:j.id,state:j.state};
 }else throw Error('invalid_operation');
 cache.clear();return data;
}
export async function dispatchConsole(request:Request,path:string[]){
 if(process.env.FEATURE_ADMIN_CONSOLE!=='true')return Response.json({state:'not_connected'},{status:404});
 if(path.length===1&&['login','logout'].includes(path[0]))return dispatchAdminRequest(path[0] as 'login'|'logout',request);
 return createConsoleHandler({origin:process.env.APP_URL??'',verify:verifyAdminConsoleSession,read,write})(request,path);
}
