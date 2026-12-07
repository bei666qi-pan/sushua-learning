import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {createVariantParentModule} from './variant-parent-module';
import {prepareVariantRequest} from './variant-request';

export function createVariantWorkerInput(runtime:PostgresRuntime) {
  const parents=createVariantParentModule(runtime);
  return {async load(jobId:string,expectedAttempt:number) {
    if(!uuid(jobId)||!Number.isInteger(expectedAttempt)||expectedAttempt<1||expectedAttempt>10) throw new Error('invalid_variant_worker_input');
    const request=await runtime.withTenant({learnerId:uuidv7()},async({query})=>{
      const result=await query<{result:Record<string,unknown>}>('SELECT load_variant_request_v1($1,$2) AS result',[jobId,expectedAttempt]);
      return result.rows[0]?.result;
    });
    if(!request||request.jobId!==jobId||!uuid(request.workspaceId)||!uuid(request.learnerId)||!uuid(request.parentVersionId)
      ||typeof request.targetDifficulty!=='number'||typeof request.maxSourceCharacters!=='number'
      ||!Number.isSafeInteger(request.maxSourceCharacters)||request.maxSourceCharacters<1||request.maxSourceCharacters>20_000) throw new Error('invalid_variant_worker_input');
    const parent=await parents.load({learnerId:request.learnerId},request.parentVersionId);
    if(parent.workspaceId!==request.workspaceId) throw new Error('variant_worker_target_mismatch');
    const prepared=prepareVariantRequest({...parent,difficultyDelta:request.targetDifficulty-parent.parentDifficulty,style:request.style,externalAiAllowed:true});
    if(parent.sources.reduce((sum,source)=>sum+source.sourceQuote.length,0)>request.maxSourceCharacters) throw new Error('variant_source_budget_exceeded');
    return {jobId,expectedAttempt,workspaceId:request.workspaceId,learnerId:request.learnerId,
      parent:{...parent,...prepared}};
  }};
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
