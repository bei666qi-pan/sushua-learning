import type {ModelProvider,ModelGenerationRequest} from '../ai/model-provider';
import type {createVariantAuditModule,VariantAuditStage} from '../ai/variant-audit-module';
import {createVariantGenerationPipeline} from './variant-generation-pipeline';
import {checkIndependentAnswer} from './independent-answer-check';
import {checkVariantMeaning} from './variant-meaning';

type Audit=ReturnType<typeof createVariantAuditModule>;
type Parent=Parameters<ReturnType<typeof createVariantGenerationPipeline>['generate']>[0];
type Outcome='generated'|'agreed'|'disagreed';

export function createAuditedVariantPipeline(input:{model:ModelProvider;identity:{provider:string;model:string};audit:Audit}) {
  return {async generate(parent:Parent,allowed:boolean) {
    const auditIds:Partial<Record<VariantAuditStage,string>>={};
    const generationModel:ModelProvider={async generateObject<T>(request:ModelGenerationRequest){
      return run('generation',model=>model.generateObject<T>(request),()=> 'generated',result=>result.object);
    }};
    const pipeline=createVariantGenerationPipeline({model:generationModel,
      checkAnswer:candidate=>run('answer',model=>checkIndependentAnswer({model,candidate,externalAiAllowed:allowed}),
        result=>result.status==='agreed'?'agreed':'disagreed',()=>candidate),
      checkMeaning:(source,candidate)=>run('meaning',model=>checkVariantMeaning({model,parent:source,candidate,externalAiAllowed:allowed}),
        result=>result.sameConcept&&result.meaningfullyChanged?'agreed':'disagreed',()=>candidate),
    });
    const result=await pipeline.generate(parent,allowed);
    return {...result,...(result.status==='validated'?{auditIds}: {})};

    async function run<T>(stage:VariantAuditStage,operation:(model:ModelProvider)=>Promise<T>,outcome:(result:T)=>Outcome,subject:(result:T)=>unknown):Promise<T> {
      let id:string|undefined;
      let providerRequestId:string|null=null;
      const model:ModelProvider={async generateObject<R>(request:ModelGenerationRequest){
        const inputHash=await auditCall(()=>input.audit.hashSubject(request.input));
        id=await auditCall(()=>input.audit.start({...input.identity,stage,inputHash,promptVersion:`variant-${stage}-v1`}));
        auditIds[stage]=id;
        const generated=await input.model.generateObject<R>(request);
        providerRequestId=generated.requestId??null;
        if(generated.provider!==input.identity.provider||generated.model!==input.identity.model) throw new Error('variant_model_mismatch');
        return generated;
      }};
      let result:T;
      try {result=await operation(model);}
      catch(error) {
        if(id) await auditCall(()=>input.audit.finish({auditId:id!,outcome:'failed',subjectHash:null,providerRequestId}));
        throw error;
      }
      if(!id) throw new Error('variant_audit_required');
      const subjectHash=await auditCall(()=>input.audit.hashSubject(subject(result)));
      await auditCall(()=>input.audit.finish({auditId:id!,outcome:outcome(result),subjectHash,providerRequestId}));
      return result;
    }
  }};
}
async function auditCall<T>(operation:()=>Promise<T>):Promise<T>{try{return await operation();}catch{throw new Error('variant_audit_failed');}}
