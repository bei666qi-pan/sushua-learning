import {currentUsageWork} from '@/features/energy/server';
import {usagePublication,billCardUsage} from '@/features/energy/usage-server';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {ModelProvider} from '../ai/model-provider';
import {calculateModelUsage,parseModelUsage} from '../ai/model-usage';
import {createFlashcardGenerationWorkerHandler,type FlashcardPublication} from './generation-worker-handler';
import {createFlashcardGenerationRequestModule} from './generation-request-module';
import {createGeneratedCardPublisher,makeGeneratedCardsReady} from './generated-card-publisher';

export function createFlashcardWorkerModule(input:{runtime:PostgresRuntime;model(context:{jobId:string;expectedAttempt:number}):ModelProvider}){
 const requests=createFlashcardGenerationRequestModule(input.runtime),publisher=createGeneratedCardPublisher(input.runtime);
 return createFlashcardGenerationWorkerHandler({
  load:jobId=>requests.load(jobId),model:input.model,
  recover:context=>publisher.recover(context,context),
  async publishBatch({jobId,expectedAttempt,source,result}){
   const usage=result.usage?parseModelUsage(result.usage):result.provider==='local-script'?calculateModelUsage(
    {inputTokens:0,cachedTokens:0,outputTokens:0},{version:'local-only',currency:'CNY',inputPerMillion:'0',cachedInputPerMillion:'0',outputPerMillion:'0'}):undefined;
   if(!usage)throw new Error('flashcard_usage_required');
   // Invocation-bound providers need their ledger binding adapter before use.

   const generationId=uuidv7(),usageId=uuidv7();
   const cards=result.cards.map(card=>({card_id:uuidv7(),version_id:uuidv7(),front:card.front,back:card.back,source_ids:card.source_ids}));
   return usagePublication(currentUsageWork(),()=>input.runtime.withTenant({workspaceId:source.workspaceId,learnerId:source.learnerId},async tx=>{
    const {query}=tx,usageContext=currentUsageWork();if(usageContext)await query('SELECT energy_usage_balance_v2($1)',[usageContext.requestId]);
    const saved=(await query<{result:FlashcardPublication}>(result.invocation?'SELECT complete_bound_flashcard_generation_v1($1,$2,$3,$4,$5,$6,$7::jsonb) AS result':'SELECT complete_flashcard_generation_v1($1,$2,$3,$4,$5::jsonb,$6::jsonb) AS result',
     result.invocation?[jobId,expectedAttempt,result.invocation.reservationId,result.invocation.inputHash,generationId,usageId,JSON.stringify(cards)]:[jobId,expectedAttempt,generationId,usageId,JSON.stringify({provider:result.provider,model:result.model,usage}),JSON.stringify(cards)])).rows[0]?.result;
    if(!saved||!Array.isArray(saved.cards)||typeof saved.generationId!=='string')throw new Error('invalid_card_publication_result');
    await makeGeneratedCardsReady(tx,saved.cards);
    if(usageContext)await billCardUsage(usageContext,tx,saved.cards.map(c=>c.versionId));
    return saved;
   }));
  },
 });
}
