import {isFeatureEnabled} from '@/lib/feature-flags';
import {parseModelRoutingConfig} from '@/features/ai/model-routing-config';
import {createSdkModelProvider} from '@/features/ai/sdk-model-provider';
import {FallbackModelProvider} from '@/features/ai/model-fallback';
import {validateRegisteredModelOutput} from '@/features/ai/model-output-contracts';
import {calculateModelUsage} from '@/features/ai/model-usage';
import type {ModelProvider} from '@/features/ai/model-provider';

/** Explicitly configured local integration adapter. No secrets are returned,
 * persisted or included in error messages. Ledger-bound production activation
 * remains separate from this bounded SDK integration path. */
export function createWorkerFlashcardModel(environment:Readonly<Record<string,string|undefined>>,fetcher?:typeof fetch):ModelProvider|undefined{
 if(!isFeatureEnabled('flashcards_v1',environment)||!isFeatureEnabled('grounded_generation',environment))return undefined;
 if(!environment.AI_MODEL_ROUTING_JSON)return undefined;
 if(environment.NODE_ENV==='production')throw new Error('production_flashcard_budget_binding_required');
 try{
  const routing=parseModelRoutingConfig(JSON.parse(environment.AI_MODEL_ROUTING_JSON));
  const rates=JSON.parse(environment.AI_MODEL_RATES_JSON??'');
  const primaryKey=environment.MINIMAX_API_KEY,backupKey=environment.VOLCANO_API_KEY;
  if(!primaryKey?.trim()||!backupKey?.trim())throw new Error();
  for(const value of [rates.minimax,rates.volcano])calculateModelUsage({inputTokens:0,cachedTokens:0,outputTokens:0},value);
  const limits={maxOutputTokens:8192,maxRequestBytes:100000};
  const primary=createSdkModelProvider({target:routing.primary,apiKey:primaryKey,rates:rates.minimax,limits,validateOutput:validateRegisteredModelOutput,fetch:fetcher});
  const fallback=createSdkModelProvider({target:routing.fallback,apiKey:backupKey,rates:rates.volcano,limits,validateOutput:validateRegisteredModelOutput,fetch:fetcher});
  return new FallbackModelProvider(primary,fallback);
 }catch{throw new Error('invalid_worker_flashcard_model_config');}
}
