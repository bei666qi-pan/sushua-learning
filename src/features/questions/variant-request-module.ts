import {currentGenerationLocale} from '@/i18n/generation';
import {assertCapacityAvailable} from '../capacity/server';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import {parseJobEnvelope} from '@sushua/job-contracts';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {createVariantParentModule} from './variant-parent-module';
import {createVariantPreparation} from './variant-preparation';

export function createVariantRequestModule(runtime:PostgresRuntime) {
  const preparation=createVariantPreparation({parents:createVariantParentModule(runtime)});
  return {async schedule(actor:{learnerId:string},value:unknown,expectedQuestionId?:string) {
    if(!record(value)) throw new Error('invalid_variant_request');
    const {idempotencyKey,budget,...request}=value;
    const prepared=await preparation.prepare(actor,request);
    if(expectedQuestionId!==undefined&&prepared.parentQuestionId!==expectedQuestionId) throw new Error('variant_parent_not_found');
    const candidate=parseJobEnvelope({schemaVersion:1,id:uuidv7(),traceId:uuidv7(),type:'question.variant',
      workspaceId:prepared.workspaceId,learnerId:actor.learnerId,resourceId:prepared.parentVersionId,
      idempotencyKey,budget,requestedAt:new Date().toISOString(),priority:0});
    const hash=createHash('sha256').update(JSON.stringify({...(currentGenerationLocale() !== "zh-CN" ? {outputLocale:currentGenerationLocale()} : {}),parentVersionId:prepared.parentVersionId,
      targetDifficulty:prepared.targetDifficulty,style:prepared.style,maxSourceCharacters:request.maxSourceCharacters,
      budget:candidate.budget,externalAiAllowed:true})).digest('hex');
    await assertCapacityAvailable();
    return runtime.withTenant({...actor,workspaceId:prepared.workspaceId},async({query})=>{
      const result=await query<{result:unknown}>('SELECT schedule_variant_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result',
        [candidate.id,candidate.traceId,prepared.parentVersionId,candidate.idempotencyKey,hash,request.difficultyDelta,
          prepared.style,request.maxSourceCharacters,JSON.stringify({generation:true,independentValidation:true}),JSON.stringify(candidate.budget)]);
      const row=result.rows[0]?.result;
      if(!record(row)||!['created','replayed'].includes(row.status as string)||!record(row.job)) throw new Error('invalid_variant_schedule_result');
      const job=row.job;
      const envelope=parseJobEnvelope({schemaVersion:job.schema_version,id:job.id,type:job.type,workspaceId:job.workspace_id,
        learnerId:job.learner_id,resourceId:job.resource_id,idempotencyKey:job.idempotency_key,traceId:job.trace_id,
        requestedAt:new Date(job.requested_at as string).toISOString(),priority:job.priority,budget:job.budget});
      if(envelope.workspaceId!==prepared.workspaceId||envelope.resourceId!==prepared.parentVersionId||envelope.type!=='question.variant') throw new Error('variant_schedule_target_mismatch');
      return {status:row.status as 'created'|'replayed',job:envelope};
    });
  }};
}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
