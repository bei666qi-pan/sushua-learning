import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';

export type VariantAuditStage='generation'|'answer'|'meaning';
export function createVariantAuditModule(runtime:PostgresRuntime,context:{jobId:string;expectedAttempt:number}) {
  const {jobId,expectedAttempt}=context;
  if(!uuid(jobId)||!Number.isInteger(expectedAttempt)||expectedAttempt<1||expectedAttempt>10) throw new Error('invalid_variant_audit_context');
  return {
    async hashSubject(value:unknown) {
      const json=JSON.stringify(value);
      if(json===undefined) throw new Error('invalid_variant_subject');
      return runtime.withTenant({learnerId:uuidv7()},async({query})=>{
        const result=await query<{hash:string}>('SELECT variant_subject_hash_v1($1::jsonb) AS hash',[json]);
        const hash=result.rows[0]?.hash;
        if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)) throw new Error('invalid_variant_subject_hash');
        return hash;
      });
    },
    async start(input:{stage:VariantAuditStage;provider:string;model:string;promptVersion:string;inputHash:string}) {
      const id=uuidv7();
      return runtime.withTenant({learnerId:uuidv7()},async({query})=>{
        const result=await query<{id:string}>('SELECT start_variant_audit_v1($1,$2,$3,$4,$5,$6,$7,$8) AS id',
          [jobId,expectedAttempt,id,input.stage,input.provider,input.model,input.promptVersion,input.inputHash]);
        if(result.rows[0]?.id!==id) throw new Error('variant_audit_identity_mismatch');
        return id;
      });
    },
    async finish(input:{auditId:string;outcome:'generated'|'agreed'|'disagreed'|'failed';subjectHash:string|null;providerRequestId:string|null}) {
      if(!uuid(input.auditId)) throw new Error('invalid_variant_audit_id');
      await runtime.withTenant({learnerId:uuidv7()},({query})=>query('SELECT finish_variant_audit_v1($1,$2,$3,$4,$5,$6)',
        [jobId,expectedAttempt,input.auditId,input.outcome,input.subjectHash,input.providerRequestId]));
    },
  };
}
function uuid(value:string){return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
