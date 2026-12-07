import {beginWorkUsage,finishWorkUsage,prepareDocumentOutput,reserveGenerationOutput,sourceUsageEvents,reserveTextOutput,type WorkUsage} from './usage-server';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {PostgresRuntime,TenantContext,TenantTransaction} from '@/db/postgres/runtime';
import type {JobHandler} from '@/features/jobs/bullmq-job-worker';
import {JobExecutionError} from '@/features/jobs/job-execution-error';
import type {JobType} from '@sushua/job-contracts';
import {ENERGY_MESSAGES} from './model';
import {fundedOutput} from './usage-server';

type WorkContext={runtime:PostgresRuntime;actor:TenantContext;source:string;id:string;partial?:boolean;usage?:WorkUsage};
const storageKey=Symbol.for('sushua.energy.work.v1');
const registry=globalThis as typeof globalThis & {[storageKey]?:AsyncLocalStorage<WorkContext>};
const workContext=registry[storageKey]??(registry[storageKey]=new AsyncLocalStorage<WorkContext>());
export function energyErrorResponse(error:unknown):Response|null{
 const code=error instanceof Error?error.message:'';if(!ENERGY_MESSAGES[code])return null;
 return Response.json({error:{code,message:ENERGY_MESSAGES[code]}},{status:code==='account_banned'?403:code==='authentication_required'?401:code==='energy_not_found'?404:['energy_request_running','energy_request_uncertain'].includes(code)||code.endsWith('_conflict')?409:402,headers:{'cache-control':'no-store'}});
}
export async function runEnergyWork<T>(runtime:PostgresRuntime,actor:TenantContext,source:string,id:string,operation:()=>Promise<T>):Promise<T>{
 const usage=await beginWorkUsage(runtime,actor,source,id);
 return workContext.run({runtime,actor,source,id,usage},async()=>{try{if(usage)await prepareDocumentOutput(usage,source,id);return await operation();}finally{if(usage)await finishWorkUsage(usage);}});
}
/** Called after trustworthy probing and before the next paid operation. */
export async function requireEnergyQuantity(quantity:number){
 const context=workContext.getStore();if(!context||context.usage)return;
 const {runtime,actor,source,id}=context;
 const result=await runtime.withTenant(actor,async tx=>{
  const row=await tx.query<{data:{ready:boolean;requestId:string;requiredQuantity:number}|null}>('SELECT energy_work_require_v1($1,$2,$3) AS data',[source,id,Math.max(0,Math.ceil(quantity))]);
  const need=row.rows[0].data;
  if(need?.ready===false){
   const table=source==='course'?'course_jobs':source==='work'?'course_work_items':'jobs';
   await tx.query(`UPDATE ${table} SET energy_need=$3::jsonb${source==='job'?'':',resume_request_id=$4'} WHERE id=$1 AND learner_id=$2`,[id,actor.learnerId,JSON.stringify({quantity:need.requiredQuantity}),...(source==='job'?[]:[need.requestId])]);
  }
  return need;
 });
 if(result?.ready===false)throw new JobExecutionError('energy_confirmation_required',{retryable:false});
}
/** Reserve a divisible document prefix without charging its unprocessed tail. */
export async function allowEnergyQuantity(quantity:number){
 const requested=Math.max(0,Math.ceil(quantity)),context=workContext.getStore();
 if(!context||context.usage)return requested;
 const result=await context.runtime.withTenant(context.actor,async tx=>
  (await tx.query<{data:{quantity:number}|null}>('SELECT energy_work_allow_v1($1,$2,$3) AS data',[context.source,context.id,requested])).rows[0].data);
 const allowed=Number(result?.quantity??requested);
 context.partial=allowed<requested;
 if(context.partial&&context.source==='job')await context.runtime.withTenant(context.actor,tx=>tx.query('UPDATE jobs SET energy_need=$2::jsonb WHERE id=$1',[context.id,JSON.stringify({quantity:allowed+1})]));
 if(allowed===0&&requested>0)throw new JobExecutionError('energy_insufficient',{retryable:false});
 return allowed;
}
export function assertEnergyComplete(){
 if(workContext.getStore()?.partial)throw new JobExecutionError('energy_insufficient',{retryable:false});
}
export async function assertEnergyActor(){
 const context=workContext.getStore();if(context)await context.runtime.withTenant(context.actor,tx=>tx.query('SELECT assert_learner_access_v1($1)',[context.actor.learnerId]));
}
export function energyJobHandlers(runtime:PostgresRuntime,handlers:Partial<Record<JobType,JobHandler>>,options?:{beforeEnergy?:(context:Parameters<JobHandler>[0])=>Promise<void>}):Partial<Record<JobType,JobHandler>>{
 return Object.fromEntries(Object.entries(handlers).map(([type,handler])=>[type,async(context:Parameters<JobHandler>[0])=>{
  if(!context.job.learnerId)return handler!(context);
  await options?.beforeEnergy?.(context);
  try{return await runEnergyWork(runtime,{learnerId:context.job.learnerId,workspaceId:context.job.workspaceId},'job',context.job.id,()=>handler!(context));}
  catch(error){const code=error instanceof Error?error.message:'';if(ENERGY_MESSAGES[code])throw new JobExecutionError(code,{retryable:false});throw error;}
 }]));
}
export async function isEnergyUnlimited(tx:{query:(sql:string,values?:unknown[])=>Promise<{rows:Array<Record<string,unknown>>}>}){
 return (await tx.query('SELECT energy_unlimited_v1() AS unlimited')).rows[0].unlimited===true;
}

export async function siteEnergyUnlimited(){
 const {getPostgresServerRuntime}=await import('@/db/postgres/server');
 return getPostgresServerRuntime().withTenant({learnerId:'00000000-0000-7000-8000-000000000001'},isEnergyUnlimited);
}

export async function includeEnergySource(documentVersionId:string){
 const context=workContext.getStore();if(!context)return;
 await context.runtime.withTenant(context.actor,tx=>tx.query('SELECT energy_include_source_v1($1,$2,$3)',[context.source,context.id,documentVersionId]));
}

export function currentUsageWork(){return workContext.getStore()?.usage;}
/** Legacy requests retain their frozen price and settle alongside each visible publication. */
export async function settleLegacyNotePart(tx:TenantTransaction,sourceChars:number){
 const context=workContext.getStore();if(!context||context.usage)return;
 await tx.query('SELECT energy_note_delivery_v1($1,$2,$3)',[context.source,context.id,sourceChars]);
}
export async function prepareTextOutput(texts:readonly string[],desiredChars?:number,minimumChars?:number){
 const context=currentUsageWork();return context?reserveTextOutput(context,texts,desiredChars,minimumChars):undefined;
}

export function registerGenerationInputs(sources:readonly {id:string;text:string}[]){
 const context=currentUsageWork();if(context)context.inputEvents=context.inputIncluded?[]:sourceUsageEvents(sources);
}
export async function prepareGenerationOutput(chars:number){
 const context=currentUsageWork();if(context)try{await reserveGenerationOutput(context,chars);}catch(error){if(error instanceof Error&&ENERGY_MESSAGES[error.message])throw new JobExecutionError(error.message,{retryable:false});throw error;}
}

/** Quotes never reserve the whole remainder of a long note. The chosen range is held separately. */
export async function noteFundingSnapshot():Promise<{allows:(texts:readonly string[],quantity:number,output:number)=>boolean}>{
 const context=workContext.getStore();
 if(!context)return {allows:()=>true};
 if(context.usage){
  const usage=context.usage;
  const data=await context.runtime.withTenant(context.actor,async tx=>(await tx.query<{data:Parameters<typeof fundedOutput>[0]}>('SELECT energy_usage_balance_v2($1) AS data',[usage.requestId])).rows[0].data);
  const {visibleCharacters}=await import('./usage-v2');
  return {allows:(texts:readonly string[],_quantity:number,output:number)=>fundedOutput(data,usage.inputIncluded?0:texts.reduce((n,text)=>n+visibleCharacters(text),0),output).maxReplyChars>=output};
 }
 const data=await context.runtime.withTenant(context.actor,async tx=>(await tx.query<{data:{quantity:number}|null}>('SELECT energy_work_budget_v1($1,$2) AS data',[context.source,context.id])).rows[0].data);
 return {allows:(...args)=>!data||args[1]<=Number(data.quantity)};
}

export async function reserveNoteOutput(texts:readonly string[],quantity:number,desiredChars:number){
 const context=workContext.getStore();
 if(context){
  const {visibleCharacters}=await import('./usage-v2');
  await context.runtime.withTenant(context.actor,async tx=>{
   const usage=context.usage;
   const data=usage?(await tx.query<{data:{usage:Record<string,number>}}>('SELECT energy_usage_balance_v2($1) AS data',[usage.requestId])).rows[0].data:undefined;
   const need=data?{usage:{...data.usage,inputChars:data.usage.inputChars+(usage!.inputIncluded?0:texts.reduce((n,text)=>n+visibleCharacters(text),0)),outputChars:data.usage.outputChars+desiredChars}}:{quantity};
   const table=context.source==='course'?'course_jobs':context.source==='work'?'course_work_items':'jobs';
   await tx.query(`UPDATE ${table} SET energy_need=$2::jsonb${context.source==='job'?'':',resume_request_id=$3'} WHERE id=$1`,[context.id,JSON.stringify(need),...(context.source==='job'?[]:[usage?.requestId??(await tx.query<{data:{requestId:string}|null}>('SELECT energy_work_budget_v1($1,$2) AS data',[context.source,context.id])).rows[0].data?.requestId??null])]);
  });
 }
 await requireEnergyQuantity(quantity);
 return await prepareTextOutput(texts,desiredChars,desiredChars)??{maxReplyChars:desiredChars,maxOutputTokens:Math.min(32768,Math.max(128,Math.ceil(desiredChars*.75)))};
}
