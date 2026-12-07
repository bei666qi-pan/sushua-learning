import {assertEnergyActor} from '@/features/energy/server';
import {readAiControl} from './ai-control';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {BudgetedModelProvider} from './budgeted-model-provider';
import {createPostgresModelBudgetLedger} from './postgres-model-budget-ledger';
import {parseModelTarget,type ModelRoutingConfig} from './model-routing-config';
import {createSdkModelProvider} from './sdk-model-provider';
import type {ModelProvider,ModelGenerationRequest,ModelCallOptions} from './model-provider';
import {isRegisteredModelRequest,validateRegisteredModelOutput} from './model-output-contracts';
import {ProviderCallNotSent,ProviderCapacityWait} from './model-fallback';
import {assertProviderCapacity} from '../capacity/provider-lease';
import {CapacityError} from '../capacity/server';

/** One provider at the existing ModelProvider seam; compose primary + fallback
 * separately. The caller supplies no rates or limits that could diverge from
 * the reservation. Credentials are never stored in a policy or receipt.
 */
export function createBudgetedSdkModelProvider(config:{
  runtime:PostgresRuntime;context:{jobId:string;expectedAttempt:number};
  target:ModelRoutingConfig['primary']|ModelRoutingConfig['fallback'];apiKey:string;
  // Optional internal adapter seam for explicitly configured custom contracts;
  // production callers default to the reviewed task registry, never `()=>true`.
  validateOutput?:(schema:unknown,value:unknown)=>boolean;fetch?:typeof fetch;
}):ModelProvider{
  const target=parseModelTarget(config.target,config.target.provider);
  const {apiKey,fetch:transport}=config;
  const customValidator=config.validateOutput;
  const validateOutput=customValidator??validateRegisteredModelOutput;
  const ledger=createPostgresModelBudgetLedger(config.runtime,config.context);
  const guarded=new BudgetedModelProvider(async(id)=>{
    const policy=await ledger.loadPolicy(id);
    if(policy.provider!==target.provider||policy.model!==target.model) throw new Error('reserved_model_identity_mismatch');
    // Conservative byte allowance for serialized messages/schema plus a margin.
    // This is NOT an exact vendor token count: real tokenizer/usage calibration
    // and overrun reconciliation remain required before production activation.
    const maxRequestBytes=Math.min(100_000,policy.maxInputTokens-1024);
    const rates={version:policy.unitRates.version,currency:policy.currency,
      inputPerMillion:policy.unitRates.inputPerMillion,cachedInputPerMillion:policy.unitRates.cachedInputPerMillion,
      outputPerMillion:policy.unitRates.outputPerMillion};
    // Visible character estimates omit JSON and reasoning tokens. The separately
    // reserved model policy bounds those tokens, with visible output billed at publication.
    return createSdkModelProvider({target,apiKey,rates,limits:{maxOutputTokens:policy.maxOutputTokens,maxRequestBytes},
      executionOptions:policy.executionOptions??{thinking:'default',effort:'low'},validateOutput,fetch:transport});
  },target,ledger);
  return {async generateObject<T>(request:ModelGenerationRequest,options:ModelCallOptions={}){
    options?.signal?.throwIfAborted();
    await assertEnergyActor();
    readAiControl(request.taskType,32768,300000);
    if(!customValidator&&!isRegisteredModelRequest(request)) throw new ProviderCallNotSent('invalid_output');
    if(!transport)try{await assertProviderCapacity(target.provider);}catch(error){
      if(error instanceof CapacityError&&error.code==='capacity_site_full')throw new ProviderCapacityWait();
      throw new ProviderCallNotSent('unavailable');
    }
    return guarded.generateObject<T>(request,options);
  }};
}
