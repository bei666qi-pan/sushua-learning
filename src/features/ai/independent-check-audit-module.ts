import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {IndependentCheckAudit} from '../questions/audited-independent-check';
import {parseModelUsage} from './model-usage';
import {createQuestionGenerationAuditModule} from './question-generation-audit-module';

/** Context is fixed per claimed Job; SQL derives the Workspace, never the caller. */
export function createIndependentCheckAudit(runtime:PostgresRuntime,context:{jobId:string;expectedAttempt:number}):IndependentCheckAudit {
  const {jobId,expectedAttempt}=context;
  if(!uuid(jobId) || !Number.isInteger(expectedAttempt) || expectedAttempt<1 || expectedAttempt>10) throw new Error('invalid_independent_audit_context');
  return {
    async bindInvocation(input){
      await createQuestionGenerationAuditModule(runtime).bindInvocation({jobId,expectedAttempt,generationId:input.auditId,invocation:input.invocation});
    },
    async finishBound(input){
      const ref=input.invocation;
      if(!uuid(input.auditId)||!ref||ref.schemaVersion!==1||!uuid(ref.reservationId)||!/^[a-f0-9]{64}$/.test(ref.inputHash)
        ||!['agreed','disagreed','manual_review_required','failed'].includes(input.status)) throw new Error('invalid_bound_independent_finish');
      const args=[jobId,expectedAttempt,ref.reservationId,ref.inputHash,input.auditId,input.status];
      await runtime.withTenant({learnerId:uuidv7()},async({query})=>{
        await query("SET LOCAL statement_timeout='5s'");
        await query('SELECT finish_bound_independent_check_v1($1,$2,$3,$4,$5,$6)',args);
      });
    },
    async start(input) {
      const id=uuidv7();
      return runtime.withTenant({learnerId:uuidv7()},async({query})=>{
        const result=await query<{id:string}>('SELECT start_independent_check_v1($1,$2,$3,$4,$5,$6,$7) AS id',
          [jobId,expectedAttempt,id,input.provider,input.model,input.promptVersion,input.inputHash]);
        if(result.rows[0]?.id!==id) throw new Error('independent_audit_identity_mismatch');
        return id;
      });
    },
    async finish(input) {
      if(!uuid(input.auditId)) throw new Error('invalid_independent_audit_id');
      if(input.usage!==undefined){
        const usage=parseModelUsage(input.usage);
        await runtime.withTenant({learnerId:uuidv7()},({query})=>query('SELECT finish_independent_check_usage_v1($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10,$11::jsonb)',
          [jobId,expectedAttempt,input.auditId,input.status,input.providerRequestId,usage.inputTokens,usage.cachedTokens,usage.outputTokens,usage.cost,usage.currency,JSON.stringify(usage.unitRates)]));
        return;
      }
      await runtime.withTenant({learnerId:uuidv7()},({query})=>query('SELECT finish_independent_check_v1($1,$2,$3,$4,$5)',
        [jobId,expectedAttempt,input.auditId,input.status,input.providerRequestId]));
    },
  };
}
function uuid(value:string){return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
