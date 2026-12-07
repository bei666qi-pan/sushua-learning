import {registerGenerationInputs,prepareGenerationOutput,currentUsageWork} from '@/features/energy/server';
import {billGeneratedOutputs,usagePublication} from '@/features/energy/usage-server';
import {resultText} from '@/features/energy/usage-v2';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {ModelProvider,ModelGenerationRequest,ModelCallOptions} from '@/features/ai/model-provider';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {JobExecutionError,type JobHandler} from '@/features/jobs/bullmq-job-worker';
import {ProviderCallFailure} from '../ai/model-fallback';
import {generateTutor} from './generate';

import {contextHash,loadTutorContext,resolveTutorFocus,type TutorRow} from './store';
export function tutorFailureCode(error:unknown){
 if(error instanceof ProviderCallFailure)return error.code;
 if(error instanceof Error&&error.message==='model_budget_unavailable')return 'tutor_service_unavailable';
 if(error instanceof Error&&/^(tutor|teacher|ai)_[a-z_]+$/.test(error.message))return error.message;
 return 'tutor_generation_failed';
}
export function createTutorWorker(runtime:PostgresRuntime,provider:ModelProvider|((context:{jobId:string;expectedAttempt:number},runtime:PostgresRuntime)=>ModelProvider)):JobHandler{return async({job,signal,reportProgress})=>{
 if(job.type!=='learning.assist'||!job.learnerId)throw new JobExecutionError('tutor_target_invalid',{retryable:false});
 const learnerId=job.learnerId;
 const serving=typeof provider==='function'?provider({jobId:job.id,expectedAttempt:job.attempt},runtime):provider;
 const receipts:unknown[]=[];
 const model:ModelProvider={async generateObject<T>(request:ModelGenerationRequest,options?:ModelCallOptions){
  try{const result=await serving.generateObject<T>(request,options);for(const failure of result.priorFailures??[])receipts.push({task:request.taskType,status:'failed',code:failure.code,receipt:failure.receipt??null});receipts.push({task:request.taskType,provider:result.provider,model:result.model,requestId:result.requestId??null,usage:result.usage??null,invocation:result.invocation??null});return result;}
  catch(error){const receipt=error&&typeof error==='object'&&'receipt' in error?error.receipt:null;receipts.push({task:request.taskType,status:'failed',receipt});throw error;}
 }};
 try{
  await reportProgress({phase:'learning_assist',percent:0,messageCode:'tutor_reading'});
  const loaded=await runtime.withTenant({learnerId,workspaceId:job.workspaceId},async tx=>{
   await requireSiteOrTaskConsent(tx,learnerId,undefined);
   const row=(await tx.query<TutorRow>(`SELECT l.*,j.state FROM learning_assists l JOIN jobs j ON j.id=l.job_id WHERE l.job_id=$1 AND j.state='running' AND j.attempt=$2 AND l.learner_id=$3`,[job.id,job.attempt,learnerId])).rows[0];
   if(!row||row.question_version_id!==job.resourceId)throw new Error('tutor_target_invalid');
   const context=await loadTutorContext(tx,learnerId,row.request);
   if(contextHash(context)!==row.context_hash)throw new Error('tutor_context_changed');
   const focus=await resolveTutorFocus(tx,learnerId,row.request);return {row,context,focus};
  });
  if(loaded.row.output)return {checkpoint:{tutorId:job.id}};
  await reportProgress({phase:'learning_assist',percent:10,messageCode:'tutor_generating'});
  const {row,context,focus}=loaded;
  registerGenerationInputs([{id:row.question_version_id,text:resultText(context.question)},...(context.response?[{id:'response',text:resultText(context.response)}]:[])]);await prepareGenerationOutput(row.mode==='hint'?2000:16000);
  const output=await generateTutor({mode:row.mode,question:context.question,sources:context.sources,response:context.response,focus},async(schema,input,tutorInstruction)=>{
   const result=await model.generateObject({schemaVersion:1,taskType:'explanation.generate',responseSchema:schema,input:{...input,unifiedTutor:true,tutorInstruction}},{signal});return result.object;
  });
  signal.throwIfAborted();
  await reportProgress({phase:'learning_assist',percent:90,messageCode:'tutor_saving'});
  await usagePublication(currentUsageWork(),()=>runtime.withTenant({learnerId,workspaceId:job.workspaceId},async tx=>{
   const usage=currentUsageWork();if(usage)await tx.query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
   await requireSiteOrTaskConsent(tx,learnerId,undefined);
   const current=await loadTutorContext(tx,learnerId,row.request);
   if(contextHash(current)!==row.context_hash)throw new Error('tutor_context_changed');
   const saved=await tx.query(`UPDATE learning_assists l SET output=$3,invocations=$4 FROM jobs j WHERE l.job_id=$1 AND j.id=l.job_id AND j.state='running' AND j.attempt=$2 AND j.timeout_at>now() RETURNING l.job_id`,[job.id,job.attempt,output,JSON.stringify(receipts)]);
   if(!saved.rows.length)throw new Error('tutor_lease_lost');
   if(usage)await billGeneratedOutputs(usage,tx,[{id:'tutor:'+job.id,text:resultText(output)}]);
  }));
  return {checkpoint:{tutorId:job.id}};
 }catch(error){
  await runtime.withTenant({learnerId},async tx=>{await tx.query('UPDATE learning_assists SET invocations=$2 WHERE job_id=$1 AND output IS NULL',[job.id,JSON.stringify(receipts)]);}).catch(()=>undefined);
  if(error instanceof JobExecutionError)throw error;
  const code=tutorFailureCode(error);
  throw new JobExecutionError(code,{retryable:code==='rate_limited'&&receipts.length===0,retryAfterMs:15000});
 }
};}
