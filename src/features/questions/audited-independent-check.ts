import {acceptsModelReceipt,type RoutedModelIdentity} from '../ai/model-receipt-identity';
import {createHash} from 'node:crypto';
import type {ModelProvider, ModelGenerationRequest, ModelCallOptions,ModelInvocationReference} from '../ai/model-provider';
import {checkIndependentAnswer} from './independent-answer-check';
import {parseModelUsage,type ModelUsage} from '../ai/model-usage';
import {ProviderCallFailure} from '../ai/model-fallback';
import {hashModelGenerationRequest} from '../ai/model-request-hash';
import {SettledModelCallFailure} from '../ai/budgeted-model-provider';

type Identity=RoutedModelIdentity & {promptVersion:string};
export type IndependentCheckAudit={
  start(input:Identity & {inputHash:string}):Promise<string>;
  finish(input:{auditId:string;status:'agreed'|'disagreed'|'manual_review_required'|'failed';providerRequestId:string|null;usage?:ModelUsage}):Promise<void>;
  finishBound?(input:{auditId:string;status:'agreed'|'disagreed'|'manual_review_required'|'failed';invocation:ModelInvocationReference}):Promise<void>;
  bindInvocation?(input:{auditId:string;invocation:ModelInvocationReference}):Promise<void>;
};

/** The audit Adapter must bind its writes to the claimed Job and Workspace. */
export function createAuditedIndependentCheck(input:{model:ModelProvider;identity:Identity;audit:IndependentCheckAudit}) {
  return async(candidate:unknown,externalAiAllowed:boolean,options:ModelCallOptions={})=>{
    options.signal?.throwIfAborted();
    let auditId:string|undefined;
    let providerRequestId:string|null=null;
    let usage:ModelUsage|undefined;
    let modelInvoked=false;
    let invocationRequired=false;
    let boundInvocation:ModelInvocationReference|undefined;
    const model:ModelProvider={async generateObject<T>(request:ModelGenerationRequest,callOptions?:ModelCallOptions){
      const expectedHash=hashModelGenerationRequest(request);
      try {
        auditId=await input.audit.start({...input.identity,inputHash:createHash('sha256').update(JSON.stringify(request.input)).digest('hex')});
        if(!auditId) throw new Error('missing_audit_id');
      } catch { throw new Error('independent_audit_failed'); }
      callOptions?.signal?.throwIfAborted();
      modelInvoked=true;
      const result=await input.model.generateObject<T>(request,callOptions).catch(async(error:unknown)=>{
        if(error instanceof SettledModelCallFailure&&error.receipt?.taskType==='question.validate'
          &&acceptsModelReceipt(input.identity,{...error.receipt,invocation:error.invocation})){
          await bindReference(error.invocation,expectedHash);
        }
        throw error;
      });
      invocationRequired=result.invocation!==undefined;
      providerRequestId=result.requestId??null;
      if(!acceptsModelReceipt(input.identity,result)) throw new Error('independent_model_mismatch');
      if(result.usage!==undefined) usage=parseModelUsage(result.usage);
      if(invocationRequired)await bindReference(result.invocation,expectedHash);
      return result;
    }};

    async function bindReference(ref:ModelInvocationReference|undefined,expectedHash:string){
        invocationRequired=true;
        if(!ref||ref.schemaVersion!==1||ref.inputHash!==expectedHash
          ||Object.keys(ref).sort().join(',')!=='inputHash,reservationId,schemaVersion'
          ||!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ref.reservationId)
          ||!input.audit.bindInvocation||!input.audit.finishBound) throw new Error('independent_invocation_unavailable');
        const invocation:ModelInvocationReference={schemaVersion:1,reservationId:ref.reservationId,inputHash:expectedHash};
        await input.audit.bindInvocation({auditId:auditId!,invocation});
        boundInvocation=invocation;
    }
    let checked:Awaited<ReturnType<typeof checkIndependentAnswer>>;
    try { checked=await checkIndependentAnswer({candidate,externalAiAllowed,model,signal:options.signal}); }
    catch(error) {
      if(error instanceof ProviderCallFailure && error.receipt?.taskType==='question.validate'
        && acceptsModelReceipt(input.identity,{...error.receipt,...(error instanceof SettledModelCallFailure?{invocation:error.invocation}:{})})){
        usage=parseModelUsage(error.receipt.usage);
        providerRequestId=error.receipt.requestId??null;
      }
      // Missing usage is not a free call. Retain the open audit for reconciliation,
      // but preserve the actionable quota/throttle reason for the job and user.
      if(error instanceof ProviderCallFailure&&['budget_exceeded','rate_limited','ai_disabled'].includes(error.code)&&!usage&&!boundInvocation)throw error;
      if(auditId) await finish('failed');
      throw error;
    }
    if(auditId) await finish(checked.status);
    return checked;

    async function finish(status:Parameters<IndependentCheckAudit['finish']>[0]['status']) {
      if(invocationRequired&&!boundInvocation)throw new Error('independent_invocation_unavailable');
      if(modelInvoked&&!usage&&input.identity.provider!=='local-script') throw new Error('independent_usage_unavailable');
      if(boundInvocation){
        try{await input.audit.finishBound!({auditId:auditId!,status,invocation:boundInvocation});}
        catch{throw new Error('independent_audit_failed');}
        return;
      }
      try { await input.audit.finish({auditId:auditId!,status,providerRequestId,...(usage?{usage}:{})}); }
      catch { throw new Error('independent_audit_failed'); }
    }
  };
}
