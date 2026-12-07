import {recoverStructuredObject} from '@/features/ai/structured-model-output';
import {calculateModelUsage} from '@/features/ai/model-usage';
import {createMiniMaxTeacher} from '@/features/tutoring/teacher-minimax';
import {isRegisteredModelRequest} from '@/features/ai/model-output-contracts';
import {ProviderCallFailure} from '@/features/ai/model-fallback';
import {FallbackModelProvider} from '@/features/ai/model-fallback';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {parseModelRoutingConfig} from '@/features/ai/model-routing-config';
import {createSdkModelProvider,taskInstructions} from '@/features/ai/sdk-model-provider';
import {validateRegisteredModelOutput} from '@/features/ai/model-output-contracts';
import type {ModelProvider,ModelGenerationRequest,ModelCallOptions} from '@/features/ai/model-provider';
import type {QuestionGenerationWorkerModel} from '@/features/questions/question-generation-worker-handler';

/** Local integration of generation and independent solving. The audit currently
 * binds one provider identity for the whole job, so it must not silently publish
 * a fallback response under the primary model's identity. */
export function createWorkerQuestionModel(environment:Readonly<Record<string,string|undefined>>,fetcher?:typeof fetch,feature:'grounded_generation'|'grounded_explanations'='grounded_generation'):{model:ModelProvider;identity:QuestionGenerationWorkerModel}|undefined{
 if(!isFeatureEnabled(feature,environment))return undefined;
 if(environment.NODE_ENV==='production')throw new Error('production_question_budget_binding_required');
 try{
  if(!environment.AI_MODEL_ROUTING_JSON){
   const teacher=createMiniMaxTeacher(environment,fetcher,{feature:feature==='grounded_explanations'?'explanation.generate':'question.generate',maxOutputTokens:32768,maxReplyChars:64000,timeoutMs:feature==='grounded_explanations'?300000:90000});
   if(!teacher)throw new Error('missing_local_worker_model');
   // Local accounting reference, not an invoice. Explicit rates override this snapshot.
   // https://platform.minimax.io/docs/guides/pricing-paygo (2026-09-08, standard <=512k)
   const rates=environment.AI_MODEL_RATES_JSON?JSON.parse(environment.AI_MODEL_RATES_JSON).minimax:
    teacher.model==='MiniMax-M3'?{version:'minimax-m3-reference-20260908',currency:'USD',inputPerMillion:'0.30',cachedInputPerMillion:'0.06',outputPerMillion:'1.20'}:undefined;
   if(feature==='grounded_generation')calculateModelUsage({inputTokens:0,cachedTokens:0,outputTokens:0},rates);
   const model:ModelProvider={async generateObject<T>(request:ModelGenerationRequest,options:ModelCallOptions={}){
    options.signal?.throwIfAborted();
    if(!isRegisteredModelRequest(request)||(feature==='grounded_generation'?!['question.generate','question.validate'].includes(request.taskType):request.taskType!=='explanation.generate'||request.input.unifiedTutor!==true||typeof request.input.tutorInstruction!=='string'))throw new ProviderCallFailure('invalid_output');
    if(new TextEncoder().encode(JSON.stringify(request)).length>100000)throw new ProviderCallFailure('invalid_output');
    const response=await teacher.answer(taskInstructions(request).replace('不要调用工具或访问外部资料。','只调用 submit_learning_result 提交结果，不访问外部资料。'),[{role:'user',content:JSON.stringify(request.input)}],options.signal,request.responseSchema as Record<string,unknown>);
    let object:unknown;
    try{object=JSON.parse(response.reply.replace(/^```(?:json)?\s*|\s*```$/g,''));}catch{throw new ProviderCallFailure('invalid_output');}
    object=recoverStructuredObject(object);
    if(!validateRegisteredModelOutput(request.responseSchema,object))throw new ProviderCallFailure('invalid_output');
    const tokens=response.usage as {prompt_tokens?:number;completion_tokens?:number;prompt_tokens_details?:{cached_tokens?:number}}|undefined;
    const usage=feature==='grounded_generation'?calculateModelUsage({inputTokens:tokens?.prompt_tokens,cachedTokens:tokens?.prompt_tokens_details?.cached_tokens??0,outputTokens:tokens?.completion_tokens},rates):undefined;
    return {object:object as T,provider:'minimax',model:teacher.model,...(usage?{usage}:{})};
   }};
   return {model,identity:{provider:'minimax',model:teacher.model,promptVersion:feature==='grounded_explanations'?'unified-tutor-v1':'material-questions-v1'}};
  }
  const routing=parseModelRoutingConfig(JSON.parse(environment.AI_MODEL_ROUTING_JSON??''));
  const rates=JSON.parse(environment.AI_MODEL_RATES_JSON??'');
  const sdk=createSdkModelProvider({target:routing.primary,apiKey:environment.MINIMAX_API_KEY??'',rates:rates.minimax,
   limits:{maxOutputTokens:32768,maxRequestBytes:100000},validateOutput:validateRegisteredModelOutput,fetch:fetcher});
  // 超时一律由 AI 控制策略决定（默认 300s，可在后台按功能调整）。
  // 这里不再包一层硬编码短超时：它会把策略覆盖掉，长文档出题会在中途被掐断，
  // 且超时异常会被上层归类成不可重试的供应商失败。
  const model:ModelProvider={generateObject(request,options={}){return sdk.generateObject(request,options);}};
  const serving=feature==='grounded_explanations'?new FallbackModelProvider(model,createSdkModelProvider({target:routing.fallback,apiKey:environment.VOLCANO_API_KEY??'',rates:rates.volcano,limits:{maxOutputTokens:32768,maxRequestBytes:100000},validateOutput:validateRegisteredModelOutput,fetch:fetcher})):model;
  return {model:serving,identity:{provider:routing.primary.provider,model:routing.primary.model,promptVersion:'material-questions-v1'}};
 }catch{throw new Error('invalid_worker_question_model_config');}
}
