import type {ModelCallOptions, ModelGenerationRequest, ModelGenerationResult, ModelProvider} from './model-provider';
import {parseModelUsage,type ModelUsage} from './model-usage';
import {waitForCapacity} from '../capacity/wait';

export type ProviderFailureReceipt={provider:string;model:string;taskType:ModelGenerationRequest['taskType'];requestId?:string;usage:ModelUsage};

export type ProviderFailureCode = 'rate_limited' | 'network' | 'timeout' | 'unavailable'
  | 'ai_disabled' | 'authentication' | 'safety_refusal' | 'insufficient_grounding' | 'invalid_output' | 'budget_exceeded';

/** Adapters classify errors; arbitrary SDK messages never authorize another call. */
export class ProviderCallFailure extends Error {
  readonly receipt?:ProviderFailureReceipt;
  retryAfterMs?:number;
  constructor(readonly code: ProviderFailureCode,receipt?:ProviderFailureReceipt) {
    super(code);
    this.name = 'ProviderCallFailure';
    if(receipt){
      if(!['question.generate','question.validate','question.variant','explanation.generate','flashcards.generate'].includes(receipt.taskType)
        ||!/^[A-Za-z0-9_.-]{1,120}$/.test(receipt.provider)||!/^[A-Za-z0-9_./:-]{1,240}$/.test(receipt.model)
        ||(receipt.requestId!==undefined&&!/^[\x21-\x7e]{1,240}$/.test(receipt.requestId))) throw new Error('invalid_provider_receipt');
      this.receipt={provider:receipt.provider,model:receipt.model,taskType:receipt.taskType,...(receipt.requestId?{requestId:receipt.requestId}:{}),usage:parseModelUsage(receipt.usage)};
    }
  }
}

/** Only an adapter's local preflight may use this. HTTP errors and timeouts
 * never prove that no billable request was sent, even if usage is absent. */
export class ProviderCallNotSent extends ProviderCallFailure {
  constructor(code:'invalid_output'|'budget_exceeded'|'ai_disabled'|'rate_limited'|'unavailable'){
    super(code);this.name='ProviderCallNotSent';
  }
}

/** An explicit provider admission refusal, before any generation was accepted. */
export class ProviderCallRejected extends ProviderCallFailure {
  constructor(code:'budget_exceeded'|'authentication'|'rate_limited'){
    super(code);this.name='ProviderCallRejected';
  }
}

/** The local concurrency guard refused dispatch; no billable request was sent. */
export class ProviderCapacityWait extends ProviderCallNotSent {
  constructor(){super('rate_limited');this.name='ProviderCapacityWait';}
}

/** A request may have reached a paid provider; no supplier text escapes. */
export class ModelOutcomeUnknown extends Error {
  constructor(){super('model_outcome_unknown');this.name='ModelOutcomeUnknown';}
}

const recoverable = new Set<ProviderFailureCode>([
  'rate_limited', 'network', 'timeout', 'unavailable', 'authentication',
]);
export function canFallback(error:unknown,allowInvalidOutput=false):error is ProviderCallFailure{
 if(!(error instanceof ProviderCallFailure))return false;
 if(error instanceof ProviderCallRejected)return true;
 if(error instanceof ProviderCallNotSent)return error.code==='rate_limited'||error.code==='unavailable';
 return !!error.receipt&&(recoverable.has(error.code)||error.code==='budget_exceeded'||(allowInvalidOutput&&error.code==='invalid_output'));
}

/** Both configured providers must already be authorized and budget-controlled. */
export class FallbackModelProvider implements ModelProvider {
  private readonly attemptTimeoutMs: number;
  private readonly cancellationCleanupMs: number;
  constructor(private readonly primary: ModelProvider, private readonly backup: ModelProvider | ModelProvider[],
    private readonly options: {attemptTimeoutMs?: number;cancellationCleanupMs?:number;allowInvalidOutputFallback?:boolean;capacityWaitMs?:number;capacityPollMs?:number} = {}) {
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? 120_000;
    this.cancellationCleanupMs = options.cancellationCleanupMs ?? 1_000;
    if (!Number.isInteger(this.attemptTimeoutMs) || this.attemptTimeoutMs < 1 || this.attemptTimeoutMs > 300_000) {
      throw new Error('invalid_model_timeout');
    }
    if (!Number.isInteger(this.cancellationCleanupMs) || this.cancellationCleanupMs < 1 || this.cancellationCleanupMs > 5_000) {
      throw new Error('invalid_model_cleanup_timeout');
    }
  }

  async generateObject<T>(request: ModelGenerationRequest, options: ModelCallOptions = {}): Promise<ModelGenerationResult<T>> {
    options.signal?.throwIfAborted();
    // Provider-local normalization must not alter the evidence sent to the backup.
    const snapshot = structuredClone(request);
    const providers=[this.primary,...(Array.isArray(this.backup)?this.backup:[this.backup])];
    return waitForCapacity(async()=>{
    const priorFailures:NonNullable<ModelGenerationResult<T>["priorFailures"]>=[];
    let sentFailure:unknown;
    for(const [index,provider] of providers.entries()){
      try{
        const result=await this.call<T>(provider,structuredClone(snapshot),options.signal);
        return this.options.allowInvalidOutputFallback&&priorFailures.length?{...result,priorFailures:[...priorFailures,...(result.priorFailures??[])]}:result;
      }catch(error){
        options.signal?.throwIfAborted();
        if(!(error instanceof ProviderCapacityWait))sentFailure??=error;
        if(index===providers.length-1)throw error instanceof ProviderCapacityWait?(sentFailure??error):error;
        if(!canFallback(error,this.options.allowInvalidOutputFallback))throw error;
        priorFailures.push({code:error.code,...(error.receipt?{receipt:error.receipt}:{})});
      }
    }
    throw new ProviderCallFailure('unavailable');
    },error=>error instanceof ProviderCapacityWait,{signal:options.signal,timeoutMs:this.options.capacityWaitMs,pollMs:this.options.capacityPollMs});
  }

  private async call<T>(provider: ModelProvider, request: ModelGenerationRequest,
    signal?: AbortSignal): Promise<ModelGenerationResult<T>> {
    signal?.throwIfAborted();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let timedOut=false;
    const interrupted = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        controller.abort(signal?.reason);
        reject(signal?.reason ?? new DOMException('Cancelled', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, {once:true});
      timer = setTimeout(() => {
        timedOut=true;
        const error = new ProviderCallFailure('timeout');
        controller.abort(error);
        reject(error);
      }, this.attemptTimeoutMs);
    });
    const providerCall=Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return provider.generateObject<T>(request, {signal:controller.signal});
    });
    try {
      const result = await Promise.race([
        interrupted,
        providerCall,
      ]);
      signal?.throwIfAborted();
      return result;
    } catch(error) {
      if(timedOut){
        await Promise.race([
          providerCall.then(()=>undefined,()=>undefined),
          new Promise<void>(resolve=>setTimeout(resolve,this.cancellationCleanupMs)),
        ]);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }
}
