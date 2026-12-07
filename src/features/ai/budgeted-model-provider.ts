import {currentGenerationLocale} from '@/i18n/generation';
import {measureLatency} from '../observability/latency-trace';
import type {ModelProvider,ModelGenerationRequest,ModelGenerationResult,ModelCallOptions,ModelInvocationReference} from './model-provider';
import {ProviderCallFailure,ProviderCallNotSent,ProviderCallRejected,ModelOutcomeUnknown,type ProviderFailureReceipt,type ProviderFailureCode} from './model-fallback';
import {parseModelUsage} from './model-usage';
import {hashModelGenerationRequest} from './model-request-hash';

/** A known failed call whose receipt was settled before it escaped the guard.
 * Consumers still verify this reference against the authoritative database.
 * No supplier message/cause or supplier-provided invocation metadata is copied.
 */
export class SettledModelCallFailure extends ProviderCallFailure{
  readonly invocation:ModelInvocationReference;
  constructor(code:ProviderFailureCode,receipt:ProviderFailureReceipt,invocation:ModelInvocationReference){
    super(code,receipt);
    this.invocation=Object.freeze({...invocation});
  }
}

/** Must be bound to an authoritative Job, configured caps and persistent ledger.
 * reserve atomically checks all scopes; unknown leaves the reservation held.
 * Methods must be idempotent by reservation ID. This interface grants no consent.
 */
export interface ModelBudgetLedger {
  reserve(input:{provider:string;model:string;taskType:ModelGenerationRequest['taskType'];inputHash:string}):Promise<string|null>;
  settle(reservationId:string,receipt:ProviderFailureReceipt):Promise<void>;
  releaseUnused(reservationId:string):Promise<void>;
  markUnknown(reservationId:string):Promise<void>;
  saveResult?(reservationId:string,result:unknown):Promise<void>;
}

/** Wrap each provider separately, inside the fallback router. */
export class BudgetedModelProvider implements ModelProvider {
  private readonly identity:{provider:string;model:string};
  // A preparation factory may load the reservation's immutable policy but must
  // not make a model call. Only the returned provider may send source data.
  constructor(private readonly model:ModelProvider|((reservationId:string)=>Promise<ModelProvider>),identity:{provider:string;model:string},private readonly ledger:ModelBudgetLedger){
    this.identity={provider:identity.provider,model:identity.model};
  }

  async generateObject<T>(request:ModelGenerationRequest,options:ModelCallOptions={}):Promise<ModelGenerationResult<T>>{
    if(currentGenerationLocale()!=='zh-CN'&&request.input.outputLocale===undefined)request={...request,input:{...request.input,outputLocale:currentGenerationLocale()}};
    options={signal:options.signal};
    options.signal?.throwIfAborted();
    const inputHash=hashModelGenerationRequest(request);
    request=structuredClone(request);
    const reservation=await this.persist('budget.reserve',()=>this.ledger.reserve({...this.identity,taskType:request.taskType,inputHash}));
    if(reservation===null) throw new ProviderCallNotSent('budget_exceeded');
    if(typeof reservation!=='string'||!reservation) throw new Error('model_budget_unavailable');
    if(options.signal?.aborted){
      await this.persist('budget.releaseUnused',()=>this.ledger.releaseUnused(reservation));
      options.signal.throwIfAborted();
    }
    let provider:ModelProvider;
    try{
      provider=typeof this.model==='function'?await measureLatency('budget.prepare',()=> (this.model as (id:string)=>Promise<ModelProvider>)(reservation)):this.model;
      if(!provider||typeof provider.generateObject!=='function') throw new Error('invalid_prepared_provider');
    }catch{
      await this.persist('budget.releaseUnused',()=>this.ledger.releaseUnused(reservation));
      options.signal?.throwIfAborted();
      throw new Error('model_preparation_unavailable');
    }
    if(options.signal?.aborted){
      await this.persist('budget.releaseUnused',()=>this.ledger.releaseUnused(reservation));
      options.signal.throwIfAborted();
    }
    let result:ModelGenerationResult<T>;
    try{result=await provider.generateObject<T>(structuredClone(request),{...options});}
    catch(error){
      if(error instanceof ProviderCallNotSent||error instanceof ProviderCallRejected){
        await this.persist('budget.releaseUnused',()=>this.ledger.releaseUnused(reservation));
      }else if(error instanceof ProviderCallFailure&&error.receipt&&this.matches(error.receipt,request)){
        const receipt={...error.receipt,usage:parseModelUsage(error.receipt.usage)};
        await this.persist('budget.settle',()=>this.ledger.settle(reservation,receipt));
        const settled=new SettledModelCallFailure(error.code,receipt,{schemaVersion:1,reservationId:reservation,inputHash});
        if(Number.isFinite(error.retryAfterMs)&&error.retryAfterMs!>0)settled.retryAfterMs=Math.min(3600000,error.retryAfterMs!);
        throw settled;
      }else{
        await this.persist('budget.markUnknown',()=>this.ledger.markUnknown(reservation));
        throw new ModelOutcomeUnknown();
      }
      throw error;
    }
    if(this.ledger.saveResult)await this.persist('budget.saveResult',()=>this.ledger.saveResult!(reservation,result));
    if(!result.usage||!this.matches({...result,taskType:request.taskType},request)){
      await this.persist('budget.markUnknown',()=>this.ledger.markUnknown(reservation));
      throw new Error('model_usage_unavailable');
    }
    let receipt:ProviderFailureReceipt;
    try{receipt={...this.identity,taskType:request.taskType,...(result.requestId?{requestId:result.requestId}:{}),usage:parseModelUsage(result.usage)};}
    catch{
      await this.persist('budget.markUnknown',()=>this.ledger.markUnknown(reservation));
      throw new Error('model_usage_unavailable');
    }
    await this.persist('budget.settle',()=>this.ledger.settle(reservation,receipt));
    options.signal?.throwIfAborted();
    return {...result,invocation:{schemaVersion:1,reservationId:reservation,inputHash}};
  }

  private matches(receipt:{provider:string;model:string;taskType:ModelGenerationRequest['taskType']},request:ModelGenerationRequest){
    return receipt.provider===this.identity.provider&&receipt.model===this.identity.model&&receipt.taskType===request.taskType;
  }
  private async persist<T>(stage:string,operation:()=>Promise<T>):Promise<T>{
    try{return await measureLatency(stage,operation);}catch{throw new Error('model_budget_unavailable');}
  }
}
