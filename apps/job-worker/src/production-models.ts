import {readAiControl} from '@/features/ai/ai-control';
import {ProviderCallNotSent} from '@/features/ai/model-fallback';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {ModelProvider} from '@/features/ai/model-provider';
import type {QuestionGenerationWorkerModel} from '@/features/questions/question-generation-worker-handler';
import {createBudgetedSdkModelProvider} from '@/features/ai/budgeted-sdk-model-provider';
import {parseModelRoutingConfig,modelApiKey,modelRoutingTargets} from '@/features/ai/model-routing-config';
import {providerEnvironment} from '@/features/ai/provider-settings';
import {FallbackModelProvider} from '@/features/ai/model-fallback';
import {isFeatureEnabled} from '@/lib/feature-flags';
type Context={jobId:string;expectedAttempt:number};
type Factory=(context:Context,runtime:PostgresRuntime)=>ModelProvider;
type Generation={model:Factory;identity:QuestionGenerationWorkerModel};
export function createProductionWorkerModels(environment:Readonly<Record<string,string|undefined>>,fetcher?:typeof fetch):{
 questionGeneration?:Generation & {resolve:()=>Generation};
 flashcardGeneration?:{model:Factory};tutoring?:{model:Factory};
}{
 const questions=isFeatureEnabled('grounded_generation',environment),cards=questions&&isFeatureEnabled('flashcards_v1',environment),tutoring=isFeatureEnabled('grounded_explanations',environment);
 if(!questions&&!cards&&!tutoring)return {};
 const preview=environment===process.env||environment.DATA_DIR!==undefined?providerEnvironment(environment):environment;
 if(!preview.AI_MODEL_ROUTING_JSON?.trim()){
  if((['minimax','volcano','mimo'] as const).some(provider=>modelApiKey(preview,provider)))throw new Error('production_model_routing_required');
  return {};
 }
 function resolve():Generation{
  // Snapshot once per job, so a settings edit cannot change a request midway.
  const env=environment===process.env||environment.DATA_DIR!==undefined?providerEnvironment(environment):environment;
  const routingText=env.AI_MODEL_ROUTING_JSON?.trim();
  if(!routingText)throw new Error('production_model_routing_required');
  let routingValue:unknown;
  try{routingValue=JSON.parse(routingText);}catch{throw new Error('invalid_model_routing');}
  const routing=parseModelRoutingConfig(routingValue);
  const targets=modelRoutingTargets(env);
  if(targets.some(target=>!modelApiKey(env,target.provider)))throw new Error('production_model_credentials_required');
  const model:Factory=(context,runtime)=>{
   const primary=createBudgetedSdkModelProvider({runtime,context,target:routing.primary,apiKey:modelApiKey(env,routing.primary.provider)!,fetch:fetcher});
   const backups=targets.slice(1).map(target=>createBudgetedSdkModelProvider({runtime,context,target,apiKey:modelApiKey(env,target.provider)!,fetch:fetcher}));
   // A receipt-bearing invalid output means the primary call really completed
   // but failed the product contract. Switch providers inside the same bounded
   // job instead of spending another job retry on the same broken response.
   // ProviderCallNotSent is still excluded by FallbackModelProvider, so local
   // input/schema mistakes never transmit source material to the backup.
   const provider=new FallbackModelProvider(primary,backups,{allowInvalidOutputFallback:true,attemptTimeoutMs:300000});
   const imageTarget=targets.find(t=>t.provider==='minimax'&&t.model==='MiniMax-M3');
   const imageProvider=imageTarget?createBudgetedSdkModelProvider({runtime,context,target:imageTarget,apiKey:modelApiKey(env,'minimax')!,fetch:fetcher}):undefined;
   // One deadline covers the call and any receipt-safe fallback. Adding a backup
   // must not shorten a paid request already in flight.
   return {generateObject(request,options={}){
    const control=readAiControl(request.taskType,131072,300000),timeout=AbortSignal.timeout(control.timeoutMs);
    const selected=request.images?.length?imageProvider:provider;if(!selected)throw new ProviderCallNotSent('unavailable');
    return selected.generateObject(request,{signal:options.signal?AbortSignal.any([options.signal,timeout]):timeout});
   }};
  };
  return {model,identity:{provider:routing.primary.provider,model:routing.primary.model,promptVersion:'material-questions-v2',fallback:{provider:routing.fallback.provider,model:routing.fallback.model},fallbacks:targets.slice(2).map(({provider,model})=>({provider,model}))}};
 }
 const initial=resolve(),dynamic:Factory=(context,runtime)=>resolve().model(context,runtime);
 return {...(questions?{questionGeneration:{...initial,model:dynamic,resolve}}:{}),...(cards?{flashcardGeneration:{model:dynamic}}:{}),...(tutoring?{tutoring:{model:dynamic}}:{})};
}
