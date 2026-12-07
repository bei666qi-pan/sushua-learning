import {registerGenerationInputs,prepareGenerationOutput} from '@/features/energy/server';
import {resultText} from '@/features/energy/usage-v2';
import {JobExecutionError,type JobHandler} from '../jobs/bullmq-job-worker';
import type {createVariantWorkerInput} from './variant-worker-input';
import {validate as isUuid} from 'uuid';

type Loaded=Awaited<ReturnType<ReturnType<typeof createVariantWorkerInput>['load']>>;
type AuditIds={generation:string;answer:string;meaning:string};
type Pipeline={generate(parent:Loaded['parent'],externalAiAllowed:boolean):Promise<{status:string;draft?:unknown;auditIds?:Partial<AuditIds>}>};

/** Pipeline and publisher must provide audited generation and transactional validation. */
export function createVariantWorkerHandler(input:{
  input:{load(jobId:string,attempt:number):Promise<Loaded>};
  pipeline:Pipeline|((context:{jobId:string;expectedAttempt:number})=>Pipeline);
  publisher:{publish(input:{jobId:string;expectedAttempt:number;parent:Loaded['parent'];draft:unknown;auditIds:AuditIds}):Promise<{questionId:string;questionVersionId:string}>};
}):JobHandler {
  return async({job,signal,reportProgress})=>{
    if(job.type!=='question.variant'||!job.learnerId) throw new JobExecutionError('variant_target_mismatch',{retryable:false});
    cancelled();
    const loaded=await input.input.load(job.id,job.attempt);
    if(loaded.jobId!==job.id||loaded.workspaceId!==job.workspaceId||loaded.learnerId!==job.learnerId
      ||loaded.expectedAttempt!==job.attempt||loaded.parent.workspaceId!==job.workspaceId||loaded.parent.parentVersionId!==job.resourceId) {
      throw new JobExecutionError('variant_target_mismatch',{retryable:false});
    }
    cancelled();
    await reportProgress({phase:'variant_generation',percent:10,messageCode:'variant_input_verified'});
    registerGenerationInputs([{id:loaded.parent.parentVersionId,text:resultText({stem:loaded.parent.stem,options:loaded.parent.options,answer:loaded.parent.answer})}]);
    await prepareGenerationOutput(8000);
    const pipeline=typeof input.pipeline==='function'?input.pipeline({jobId:job.id,expectedAttempt:job.attempt}):input.pipeline;
    const result=await pipeline.generate(loaded.parent,true);
    cancelled();
    if(result.status!=='validated'||result.draft===undefined) throw new JobExecutionError('variant_validation_failed',{retryable:false});
    const {generation,answer,meaning}=result.auditIds??{};
    if(!generation||!answer||!meaning||![generation,answer,meaning].every(isUuid)
      ||new Set([generation,answer,meaning]).size!==3) throw new JobExecutionError('variant_audit_required',{retryable:false});
    // The publication transaction must verify persisted outcomes and candidate hashes.
    const published=await input.publisher.publish({jobId:job.id,expectedAttempt:job.attempt,parent:loaded.parent,draft:result.draft,auditIds:{generation,answer,meaning}});
    const checkpoint={questionId:published.questionId,questionVersionId:published.questionVersionId,parentVersionId:loaded.parent.parentVersionId};
    await reportProgress({phase:'variant_generation',percent:100,messageCode:'variant_published'},checkpoint);
    return {checkpoint};

    function cancelled(){if(signal.aborted) throw new JobExecutionError('variant_cancelled',{retryable:false});}
  };
}
