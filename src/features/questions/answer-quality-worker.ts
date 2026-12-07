import {registerGenerationInputs,prepareGenerationOutput,currentUsageWork} from '@/features/energy/server';
import {billGeneratedOutputs,usagePublication} from '@/features/energy/usage-server';
import {resultText} from '@/features/energy/usage-v2';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {ModelProvider} from '../ai/model-provider';
import {requireSiteOrTaskConsent} from '../ai/site-consent';
import {JobExecutionError,type JobHandler} from '../jobs/bullmq-job-worker';
import {checkIndependentAnswer} from './independent-answer-check';
import {reviewAnswerDrafts,summarizeAnswerQuality,type AnswerQualitySummary} from './answer-quality-review';

type RequestRow={question_version_ids:string[];results:AnswerQualitySummary|null};
type DraftRow={id:string;type:string;stem:string;options:unknown;answer:unknown;sources:unknown};

export function createAnswerQualityWorker(runtime:PostgresRuntime,provider:ModelProvider|((context:{jobId:string;expectedAttempt:number},runtime:PostgresRuntime)=>ModelProvider)):JobHandler{
 return async({job,signal,reportProgress})=>{
  if(job.type!=='question.validate'||!job.learnerId)throw new JobExecutionError('answer_quality_target_invalid',{retryable:false});
  const actor={learnerId:job.learnerId,workspaceId:job.workspaceId};
  const serving=typeof provider==='function'?provider({jobId:job.id,expectedAttempt:job.attempt},runtime):provider;
  try{
   const loaded=await runtime.withTenant(actor,async tx=>{
    await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
    const request=(await tx.query<RequestRow>(`SELECT a.question_version_ids,a.results FROM answer_quality_requests a JOIN jobs j ON j.id=a.job_id
      WHERE a.job_id=$1 AND j.state='running' AND j.attempt=$2 AND j.learner_id=$3 AND j.timeout_at>now()`,[job.id,job.attempt,actor.learnerId])).rows[0];
    if(!request)throw Error('answer_quality_target_invalid');
    if(request.results)return {request,items:[] as Array<{versionId:string;draft:unknown}>};
    const rows=(await tx.query<DraftRow>(`SELECT v.id,q.type,v.stem,v.options,v.answer,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('block_id',s.block_id,'source_quote',s.source_quote,'context',left(sushua_source_representation(b.text,b.markdown,b.block_type::text,s.source_representation),2000))),'[]'::jsonb)
        FROM question_sources s JOIN blocks b ON b.id=s.block_id AND b.workspace_id=s.workspace_id AND b.source_hash=s.source_hash AND b.deleted_at IS NULL
        WHERE s.question_version_id=v.id) AS sources
      FROM question_versions v JOIN questions q ON q.current_version_id=v.id AND q.workspace_id=v.workspace_id
      WHERE v.workspace_id=$1 AND v.id=ANY($2::uuid[]) AND q.origin IN ('ai','variant') AND q.status='ready'`,[actor.workspaceId,request.question_version_ids])).rows;
    const byId=new Map(rows.map(row=>[row.id,row]));
    const items=request.question_version_ids.map(id=>{
     const row=byId.get(id);if(!row)throw Error('answer_quality_source_changed');
     return {versionId:id,draft:{type:row.type,stem:row.stem,options:row.options,answer:row.answer,sources:row.sources}};
    });
    return {request,items};
   });
   if(loaded.request.results)return {checkpoint:loaded.request.results};
   registerGenerationInputs(loaded.items.map(item=>({id:item.versionId,text:resultText(item.draft)})));await prepareGenerationOutput(Math.max(1000,loaded.items.length*100));
   await reportProgress({phase:'answer_quality',percent:10,total:loaded.items.length,messageCode:'answer_quality_reviewing'});
   const reviewed=await reviewAnswerDrafts({items:loaded.items,signal,checkAnswer:async(draft,options)=>{
    try{
     return await checkIndependentAnswer({model:serving,candidate:draft,externalAiAllowed:true,signal:options?.signal});
    }catch(error){
     options?.signal?.throwIfAborted();
     const code=error instanceof Error?error.message:'';
     if(code.startsWith('invalid_independent')||code==='invalid_candidate_answer')return {status:'manual_review_required' as const};
     throw error;
    }
   }});
   signal.throwIfAborted();
   const summary=summarizeAnswerQuality(reviewed);
   await usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
    const usage=currentUsageWork();if(usage)await tx.query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
    await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
    const active=await tx.query<{active:boolean}>('SELECT lock_answer_quality_job_v1($1,$2) AS active',[job.id,job.attempt]);
    if(!active.rows[0]?.active)throw Error('answer_quality_lease_lost');
    const request=(await tx.query<RequestRow>('SELECT question_version_ids,results FROM answer_quality_requests WHERE job_id=$1 FOR UPDATE',[job.id])).rows[0];
    if(request.results)return;
    for(const item of reviewed)await tx.query('SELECT record_answer_quality_v1($1,$2)',[item.versionId,item.status]);
    if(usage)await billGeneratedOutputs(usage,tx,[{id:'answer-quality:'+job.id,text:`已核对 ${summary.agreed} 题，${summary.disagreed} 题存疑，${summary.manualReviewRequired} 题待确认。`}]);
    await tx.query('UPDATE answer_quality_requests SET results=$2::jsonb WHERE job_id=$1',[job.id,JSON.stringify(summary)]);
   }));
   return {checkpoint:{agreed:summary.agreed,disagreed:summary.disagreed,manualReviewRequired:summary.manualReviewRequired,disagreedVersionIds:summary.disagreedVersionIds}};
  }catch(error){
   if(error instanceof JobExecutionError)throw error;
   const code=error instanceof Error&&/^(answer_quality|ai|budget|model|rate|quota|external)_[a-z_]+$/.test(error.message)?error.message:'answer_quality_failed';
   throw new JobExecutionError(code,{retryable:false});
  }
 };
}
