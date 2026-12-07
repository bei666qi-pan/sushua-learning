import {parseModelExecutionOptions,type ModelExecutionOptions} from './model-execution';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {ModelBudgetLedger} from './budgeted-model-provider';
import {ProviderCallFailure,type ProviderFailureReceipt} from './model-fallback';
import type {ModelUsage} from './model-usage';
import type {ModelInvocationReference} from './model-provider';

export type SettledModelInvocation=ModelInvocationReference&ProviderFailureReceipt;

export type ReservedModelBudgetPolicy={
  reservationId:string;inputHash:string;provider:string;model:string;taskType:ProviderFailureReceipt['taskType'];executionOptions?:ModelExecutionOptions;
  maxInputTokens:number;maxOutputTokens:number;currency:'CNY';unitRates:ModelUsage['unitRates'];
};

/** Worker-only connection; EXECUTE on ledger/policy functions, no table grants.
 * SQL derives Workspace/Learner and pricing from the claimed Job and trusted
 * configuration. This adapter neither grants consent nor configures SDK caps.
 * Each reserve is a new invocation. An uncertain reserve is NOT automatically
 * retried: its hold survives for reconciliation without risking a second call.
 */
export function createPostgresModelBudgetLedger(
  runtime:PostgresRuntime,context:{jobId:string;expectedAttempt:number},
):ModelBudgetLedger&{
  loadPolicy(reservationId:string):Promise<ReservedModelBudgetPolicy>;
  loadSettled(ref:ModelInvocationReference,task:ProviderFailureReceipt['taskType']):Promise<SettledModelInvocation>;
} {
  const {jobId,expectedAttempt}=context;
  if(!uuid(jobId)||!Number.isInteger(expectedAttempt)||expectedAttempt<1||expectedAttempt>10){
    throw new Error('invalid_model_budget_context');
  }
  async function transaction<T>(operation:(tx:TenantTransaction)=>Promise<T>):Promise<T>{
    return runtime.withTenant({learnerId:uuidv7()},async(tx)=>{
      await tx.query("SET LOCAL statement_timeout='5s'");
      return operation(tx);
    });
  }
  async function finish(id:string,state:'unknown'|'released'|'settled',receipt:ProviderFailureReceipt|null=null){
    if(!uuid(id)) throw new Error('invalid_model_budget_reservation');
    await transaction(({query})=>query('SELECT finish_model_budget_v1($1,$2,$3,$4,$5::jsonb)',
      [jobId,expectedAttempt,id,state,receipt===null?null:JSON.stringify(receipt)]));
  }
  return {
    async loadSettled(ref,task){
      if(ref.schemaVersion!==1||!uuid(ref.reservationId)||!/^[a-f0-9]{64}$/.test(ref.inputHash)) throw new Error('invalid_model_invocation');
      const {reservationId,inputHash}=ref;
      return transaction(async({query})=>{
        const result=await query<{invocation:unknown}>('SELECT load_settled_model_invocation_v1($1,$2,$3,$4,$5) AS invocation',
          [jobId,expectedAttempt,reservationId,inputHash,task]);
        const raw=result.rows[0]?.invocation;
        if(!raw||typeof raw!=='object'||Array.isArray(raw)) throw new Error('invalid_settled_model_invocation');
        const value=raw as Record<string,unknown>;
        if(value.schemaVersion!==1||value.reservationId!==reservationId||value.inputHash!==inputHash||value.taskType!==task){
          throw new Error('invalid_settled_model_invocation');
        }
        const receipt=new ProviderCallFailure('invalid_output',{
          provider:value.provider as string,model:value.model as string,taskType:task,
          ...(value.requestId!==undefined?{requestId:value.requestId as string}:{}),usage:value.usage as ModelUsage,
        }).receipt!;
        return {schemaVersion:1,reservationId,inputHash,...receipt};
      });
    },
    async loadPolicy(id){
      if(!uuid(id)) throw new Error('invalid_model_budget_reservation');
      return transaction(async({query})=>{
        const result=await query<{policy:unknown}>('SELECT load_model_budget_policy_v2($1,$2,$3) AS policy',[jobId,expectedAttempt,id]);
        return parsePolicy(result.rows[0]?.policy,id);
      });
    },
    async reserve(input){
      const {provider,model,taskType,inputHash}=input;
      const id=uuidv7();
      return transaction(async({query})=>{
        const result=await query<{id:string|null}>('SELECT reserve_model_budget_v2($1,$2,$3,$4,$5,$6,$7) AS id',
          [jobId,expectedAttempt,id,provider,model,taskType,inputHash]);
        const actual=result.rows[0]?.id;
        if(actual!==null&&actual!==id) throw new Error('model_budget_identity_mismatch');
        return actual;
      });
    },
    async saveResult(id,result){await transaction(({query})=>query('SELECT save_model_response_v2($1,$2,$3,$4::jsonb)',[jobId,expectedAttempt,id,JSON.stringify(result)]));},
    async settle(id,receipt){
      // Shares the provider receipt's strict whitelist and exact-cost validator;
      // the database independently recomputes against snapshotted trusted rates.
      const validated=new ProviderCallFailure('invalid_output',receipt).receipt!;
      await finish(id,'settled',validated);
    },
    releaseUnused:(id)=>finish(id,'released'),
    markUnknown:(id)=>finish(id,'unknown'),
  };
}

function uuid(value:string){return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}

function parsePolicy(value:unknown,id:string):ReservedModelBudgetPolicy{
  if(!value||typeof value!=='object'||Array.isArray(value)) throw new Error('invalid_reserved_model_policy');
  const p=value as Record<string,unknown>;
  if(p.schemaVersion!==1||p.reservationId!==id||p.currency!=='CNY'||typeof p.provider!=='string'||typeof p.model!=='string'
    ||typeof p.inputHash!=='string'||!/^[a-f0-9]{64}$/.test(p.inputHash)
    ||(!['question.generate','question.validate','flashcards.generate','explanation.generate'].includes(String(p.taskType)))
    ||!tokenLimit(p.maxInputTokens)||!tokenLimit(p.maxOutputTokens)) throw new Error('invalid_reserved_model_policy');
  const receipt=new ProviderCallFailure('invalid_output',{
    provider:p.provider,model:p.model,taskType:p.taskType as ProviderFailureReceipt['taskType'],
    usage:{inputTokens:0,cachedTokens:0,outputTokens:0,cost:'0.000000',currency:'CNY',unitRates:p.unitRates as ModelUsage['unitRates']},
  }).receipt!;
  return {reservationId:id,inputHash:p.inputHash as string,provider:receipt.provider,model:receipt.model,taskType:receipt.taskType,
    ...(p.executionOptions&&Object.keys(p.executionOptions).length?{executionOptions:parseModelExecutionOptions(p.executionOptions)}:{}),maxInputTokens:p.maxInputTokens,maxOutputTokens:p.maxOutputTokens,currency:'CNY',unitRates:receipt.usage.unitRates};
}
function tokenLimit(value:unknown):value is number{return typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=2147483647;}
