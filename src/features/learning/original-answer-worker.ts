import {currentUsageWork,registerGenerationInputs,prepareGenerationOutput} from '@/features/energy/server';
import {billGeneratedOutputs,usagePublication} from '@/features/energy/usage-server';
import {resultText} from '@/features/energy/usage-v2';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {ModelProvider,ModelGenerationRequest,ModelCallOptions} from '../ai/model-provider';
import {requireSiteOrTaskConsent} from '../ai/site-consent';
import {JobExecutionError,type JobHandler} from '../jobs/bullmq-job-worker';
import {completeOriginalAnswers,isOriginalAnswerReady,type OriginalInput} from './complete-answers';
import {ProviderCallFailure} from '../ai/model-fallback';
import {originalStructureIssue} from './original-structure';

type RequestRow={question_version_ids:string[];published_version_ids:string[]|null;output?:Awaited<ReturnType<typeof completeOriginalAnswers>>};
type ResolvedAnswerRow={requested_id:string;current_version_id:string};
export function createOriginalAnswerWorker(runtime:PostgresRuntime,provider:ModelProvider|((context:{jobId:string;expectedAttempt:number},runtime:PostgresRuntime)=>ModelProvider)):JobHandler{return async({job,signal,reportProgress})=>{
 if(job.type!=='question.answer'||!job.learnerId)throw new JobExecutionError('original_target_invalid',{retryable:false});
 const actor={learnerId:job.learnerId,workspaceId:job.workspaceId},receipts:unknown[]=[];
 const serving=typeof provider==='function'?provider({jobId:job.id,expectedAttempt:job.attempt},runtime):provider;
 try{
  const loaded=await runtime.withTenant(actor,async tx=>{
   await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   const request=(await tx.query<RequestRow>(`SELECT a.* FROM original_answer_requests a JOIN jobs j ON j.id=a.job_id WHERE a.job_id=$1 AND j.state='running' AND j.attempt=$2 AND j.learner_id=$3 AND j.timeout_at>now()`,[job.id,job.attempt,actor.learnerId])).rows[0];
   if(!request)throw Error('original_target_invalid');if(request.published_version_ids)return {request,questions:[],resolvedVersionIds:request.published_version_ids};
   const questions=(await tx.query<OriginalInput & {rubric:unknown}>(`SELECT v.id,q.type,v.stem,v.options,v.rubric FROM question_versions v JOIN questions q ON q.current_version_id=v.id WHERE v.workspace_id=$1 AND v.id=ANY($2::uuid[]) AND q.status<>'archived' AND jsonb_array_length(v.answer)=0 AND EXISTS(SELECT 1 FROM question_sources s JOIN blocks b ON b.id=s.block_id AND b.source_hash=s.source_hash AND b.deleted_at IS NULL JOIN document_versions dv ON dv.id=s.document_version_id AND dv.status='ready' JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL WHERE s.question_version_id=v.id AND s.document_version_id=$3 AND s.relation='supports_stem') ORDER BY v.id`,[actor.workspaceId,request.question_version_ids,job.resourceId])).rows;
   const resolved=(await tx.query<ResolvedAnswerRow>(`SELECT requested.id AS requested_id,current.id AS current_version_id FROM question_versions requested JOIN questions q ON q.id=requested.question_id AND q.workspace_id=requested.workspace_id AND q.status<>'archived' JOIN question_versions current ON current.id=q.current_version_id AND current.workspace_id=requested.workspace_id WHERE requested.workspace_id=$1 AND requested.id=ANY($2::uuid[]) AND jsonb_array_length(current.answer)>0 AND EXISTS(SELECT 1 FROM question_sources s JOIN blocks b ON b.id=s.block_id AND b.source_hash=s.source_hash AND b.deleted_at IS NULL JOIN document_versions dv ON dv.id=s.document_version_id AND dv.status='ready' JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL WHERE s.question_version_id=current.id AND s.document_version_id=$3 AND s.relation='supports_stem') ORDER BY requested.id`,[actor.workspaceId,request.question_version_ids,job.resourceId])).rows;
   if(questions.length+resolved.length!==request.question_version_ids.length)throw Error('original_source_changed');return {request,questions,resolvedVersionIds:resolved.map(row=>row.current_version_id)};
  });
  if(loaded.request.published_version_ids)return {checkpoint:{questionVersionIds:loaded.request.published_version_ids}};
  if(!loaded.questions.length){
   const versions=await runtime.withTenant(actor,async tx=>{
    const request=(await tx.query<RequestRow>('SELECT * FROM original_answer_requests WHERE job_id=$1 FOR UPDATE',[job.id])).rows[0];
    if(request.published_version_ids)return request.published_version_ids;
    await tx.query("UPDATE original_answer_requests SET output='[]'::jsonb,published_version_ids=$2::uuid[] WHERE job_id=$1",[job.id,loaded.resolvedVersionIds]);
    return loaded.resolvedVersionIds;
   });
   return {checkpoint:{questionVersionIds:versions}};
  }
  registerGenerationInputs(loaded.questions.map(q=>({id:q.id,text:resultText(q)})));
  if(!loaded.request.output)await prepareGenerationOutput(Math.max(2000,loaded.questions.length*2000));
  if(loaded.questions.some(q=>originalStructureIssue(q.rubric)))throw Error('original_structure_invalid');
  const model:ModelProvider={async generateObject<T>(request:ModelGenerationRequest,options?:ModelCallOptions){
   const result=await serving.generateObject<T>(request,options);const receipt={task:request.taskType,round:request.input.round,provider:result.provider,model:result.model,requestId:result.requestId??null,usage:result.usage??null,invocation:result.invocation??null};receipts.push(receipt);
   await runtime.withTenant(actor,tx=>tx.query("UPDATE original_answer_requests SET invocations=coalesce(invocations,'[]'::jsonb)||$2::jsonb WHERE job_id=$1",[job.id,JSON.stringify([receipt])]));return result;
  }};
  await reportProgress({phase:'original_answers',percent:10,total:loaded.questions.length,messageCode:'original_solving'});
  const output=loaded.request.output??await completeOriginalAnswers(loaded.questions,model,signal);
  await runtime.withTenant(actor,tx=>tx.query('UPDATE original_answer_requests SET output=$2::jsonb WHERE job_id=$1',[job.id,JSON.stringify(output)]));signal.throwIfAborted();
  const versions=await usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
   const usage=currentUsageWork();if(usage)await tx.query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
   await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
   const active=await tx.query<{active:boolean}>('SELECT lock_original_answer_job_v1($1,$2) AS active',[job.id,job.attempt]);if(!active.rows[0]?.active)throw Error('original_lease_lost');
   const request=(await tx.query<RequestRow>('SELECT * FROM original_answer_requests WHERE job_id=$1 FOR UPDATE',[job.id])).rows[0];if(request.published_version_ids)return request.published_version_ids;
   const ids:string[]=[...loaded.resolvedVersionIds];
   for(const answer of output){
    const old=(await tx.query<{question_id:string;version:number}>(`SELECT v.question_id,v.version FROM question_versions v JOIN questions q ON q.current_version_id=v.id WHERE v.workspace_id=$1 AND v.id=$2 AND q.status<>'archived' FOR UPDATE OF q`,[actor.workspaceId,answer.id])).rows[0];
    if(!old){
     const current=(await tx.query<{id:string}>(`SELECT current.id FROM question_versions requested JOIN questions q ON q.id=requested.question_id AND q.workspace_id=requested.workspace_id AND q.status<>'archived' JOIN question_versions current ON current.id=q.current_version_id AND jsonb_array_length(current.answer)>0 WHERE requested.workspace_id=$1 AND requested.id=$2 AND EXISTS(SELECT 1 FROM question_sources s JOIN blocks b ON b.id=s.block_id AND b.source_hash=s.source_hash AND b.deleted_at IS NULL JOIN document_versions dv ON dv.id=s.document_version_id AND dv.status='ready' JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL WHERE s.question_version_id=current.id AND s.document_version_id=$3 AND s.relation='supports_stem')`,[actor.workspaceId,answer.id,job.resourceId])).rows[0];
     if(!current)throw Error('original_source_changed');
     if(!ids.includes(current.id))ids.push(current.id);
     continue;
    }
    const live=await tx.query(`SELECT 1 FROM question_sources s JOIN blocks b ON b.id=s.block_id AND b.source_hash=s.source_hash AND b.deleted_at IS NULL JOIN document_versions dv ON dv.id=s.document_version_id AND dv.status='ready' JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL WHERE s.question_version_id=$1 AND s.document_version_id=$2`,[answer.id,job.resourceId]);if(!live.rows.length)throw Error('original_source_changed');
    const id=uuidv7();
    await tx.query(`INSERT INTO question_versions(id,workspace_id,question_id,version,stem,options,answer,rubric,explanation,difficulty,cognitive_level,chapter,confidence,generator_model,prompt_version,created_by_learner_id) SELECT $1,workspace_id,question_id,version+1,stem,options,$2::jsonb,rubric||$3::jsonb,$4,difficulty,cognitive_level,chapter,0,$5,'original-answer-v1',created_by_learner_id FROM question_versions WHERE id=$6`,[id,JSON.stringify(answer.answer),JSON.stringify({answerOrigin:'ai_solved',answerValidation:answer.validation,gradingMode:answer.gradingMode,answerCompletionJobId:job.id,originalVersionId:answer.id}),`AI 补充参考答案${answer.validation==='disagreed'?'（答案尚不确定，暂未加入练习）':''}\n${answer.explanation}`,String((receipts[0] as {model?:string})?.model??''),answer.id]);
    await tx.query(`INSERT INTO question_sources(question_version_id,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation) SELECT $1,workspace_id,document_version_id,page_id,block_id,bbox,source_quote,source_hash,relation FROM question_sources WHERE question_version_id=$2 AND relation='supports_stem'`,[id,answer.id]);
    await tx.query("UPDATE questions SET current_version_id=$1 WHERE id=$2 AND workspace_id=$3",[id,old.question_id,actor.workspaceId]);
    // The version-change trigger resets confirmation and status. Publish only after it runs.
    await tx.query("UPDATE questions SET status=$3 WHERE id=$1 AND current_version_id=$2",[old.question_id,id,isOriginalAnswerReady(answer)?'ready':'draft']);ids.push(id);
   }
   if(usage)await billGeneratedOutputs(usage,tx,output.map(answer=>({id:'answer:'+answer.id,text:resultText({answer:answer.answer,explanation:answer.explanation})})));
   await tx.query('UPDATE original_answer_requests SET output=$2::jsonb,published_version_ids=$3::uuid[] WHERE job_id=$1',[job.id,JSON.stringify(output),ids]);
   return ids;
  }));
  return {checkpoint:{questionVersionIds:versions}};
 }catch(error){if(error instanceof JobExecutionError)throw error;const detail=error as {name?:unknown;code?:unknown;constraint?:unknown};console.error(JSON.stringify({event:'original_answer_failure',jobId:job.id,errorClass:typeof detail?.name==='string'?detail.name:'unknown',providerCode:error instanceof ProviderCallFailure?error.code:null,databaseCode:typeof detail?.code==='string'&&/^[0-9A-Z]{5}$/.test(detail.code)?detail.code:null,constraint:typeof detail?.constraint==='string'&&/^[a-z0-9_]+$/.test(detail.constraint)?detail.constraint:null}));const code=error instanceof ProviderCallFailure?`original_answers_${error.code}`:error instanceof Error&&/^(original|ai|budget|model|rate|quota)_[a-z_]+$/.test(error.message)?error.message:'original_answer_failed';throw new JobExecutionError(code,{retryable:false});}
};}
