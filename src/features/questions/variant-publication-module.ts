import {currentUsageWork} from '@/features/energy/server';
import {billQuestionUsage,usagePublication} from '@/features/energy/usage-server';
import {v7 as uuidv7,validate as isUuid} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {validateGroundedQuestionDraft} from './grounded-question-draft-validator';

type PublicationInput={jobId:string;expectedAttempt:number;draft:unknown;auditIds:{generation:string;answer:string;meaning:string}};

/** Parent identity and provenance are derived by SQL from the persisted job. */
export function createVariantPublicationModule(runtime:PostgresRuntime) {
  return {async publish(input:PublicationInput):Promise<{questionId:string;questionVersionId:string}> {
    const {generation,answer,meaning}=input.auditIds??{};
    if(![input.jobId,generation,answer,meaning].every(value=>typeof value==='string'&&isUuid(value))
      ||new Set([generation,answer,meaning]).size!==3
      ||!Number.isInteger(input.expectedAttempt)||input.expectedAttempt<1||input.expectedAttempt>10) {
      throw new Error('invalid_variant_publication_context');
    }
    const validation=validateGroundedQuestionDraft(input.draft);
    if(!validation.ok) throw new Error(`invalid_variant_draft:${validation.issues[0].code}`);
    const draft=JSON.stringify(input.draft);
    const usage=currentUsageWork();
    return usagePublication(usage,()=>runtime.withTenant(usage?.actor??{learnerId:uuidv7()},async tx=>{
      const {query}=tx;if(usage)await query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
      const result=await query<{result:unknown}>(
        'SELECT publish_variant_v1($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS result',
        [input.jobId,input.expectedAttempt,uuidv7(),uuidv7(),draft,generation,answer,meaning]);
      const row=result.rows[0]?.result;
      if(!row||typeof row!=='object'||!('questionId' in row)||!('questionVersionId' in row)
        ||typeof row.questionId!=='string'||typeof row.questionVersionId!=='string'
        ||!isUuid(row.questionId)||!isUuid(row.questionVersionId)) throw new Error('variant_publication_result_invalid');
      if(usage)await billQuestionUsage(usage,tx,row.questionVersionId,input.draft);
      return {questionId:row.questionId,questionVersionId:row.questionVersionId};
    }));
  }};
}
