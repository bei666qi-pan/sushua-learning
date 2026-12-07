import {currentUsageWork} from '@/features/energy/server';
import {usagePublication,billCardUsage} from '@/features/energy/usage-server';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import type {FlashcardPublication} from './generation-worker-handler';

export type PreparedCardBatch={jobId:string;expectedAttempt:number;generationId:string;deckId:string;cards:Array<{
 cardId:string;versionId:string;front:string;back:string;sourceIds:string[];
}>};

/** Publishes an already audited, persisted generation receipt. IDs and content
 * must be retained by the caller across retries, never regenerated here. */
export function createGeneratedCardPublisher(runtime:PostgresRuntime){
 return {
 async recover(actor:{workspaceId:string;learnerId:string},input:{jobId:string;expectedAttempt:number}):Promise<FlashcardPublication|null>{
  if(![actor?.workspaceId,actor?.learnerId,input?.jobId].every(uuid)||!Number.isSafeInteger(input.expectedAttempt)||input.expectedAttempt<1)throw new Error('invalid_card_batch');
  return usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
   const {query}=tx,usageContext=currentUsageWork();if(usageContext)await query('SELECT energy_usage_balance_v2($1)',[usageContext.requestId]);
   const result=(await query<{result:FlashcardPublication|null}>('SELECT recover_generated_cards_v1($1,$2) AS result',[input.jobId,input.expectedAttempt])).rows[0]?.result;
   if(result===null)return null;
   if(!result||!uuid(result.generationId)||!Array.isArray(result.cards)||result.cards.length>50||result.cards.some(c=>!uuid(c.cardId)||!uuid(c.versionId)))throw new Error('invalid_card_publication_result');
   await makeGeneratedCardsReady(tx,result.cards);
   if(usageContext)await billCardUsage(usageContext,tx,result.cards.map(c=>c.versionId));
   return result;
  }));
 },
 async publish(actor:{workspaceId:string;learnerId:string},batch:PreparedCardBatch):Promise<FlashcardPublication>{
  if(!batch||![actor?.workspaceId,actor?.learnerId,batch.jobId,batch.generationId,batch.deckId].every(uuid)
   ||!Number.isSafeInteger(batch.expectedAttempt)||batch.expectedAttempt<1||!Array.isArray(batch.cards)||batch.cards.length>50
   ||batch.cards.some(c=>!c||!uuid(c.cardId)||!uuid(c.versionId)||!text(c.front)||!text(c.back)
    ||!Array.isArray(c.sourceIds)||!c.sourceIds.length||c.sourceIds.length>100||!c.sourceIds.every(uuid)))throw new Error('invalid_card_batch');
  const cards=batch.cards.map(c=>({card_id:c.cardId,version_id:c.versionId,front:c.front,back:c.back,source_ids:c.sourceIds}));
  return usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
   const {query}=tx,usageContext=currentUsageWork();if(usageContext)await query('SELECT energy_usage_balance_v2($1)',[usageContext.requestId]);
   const result=(await query<{result:FlashcardPublication}>('SELECT publish_generated_cards_v1($1,$2,$3,$4,$5::jsonb) AS result',
    [batch.jobId,batch.expectedAttempt,batch.generationId,batch.deckId,JSON.stringify(cards)])).rows[0]?.result;
   if(!result||result.generationId!==batch.generationId||!Array.isArray(result.cards)||result.cards.length!==cards.length
    ||result.cards.some((c,i)=>c.cardId!==cards[i].card_id||c.versionId!==cards[i].version_id))throw new Error('invalid_card_publication_result');
   await makeGeneratedCardsReady(tx,result.cards);
   if(usageContext)await billCardUsage(usageContext,tx,result.cards.map(c=>c.versionId));
   return result;
  }));
 }};
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function text(value:unknown):value is string{return typeof value==='string'&&value.trim().length>0&&value.length<=20000;}

export async function makeGeneratedCardsReady(tx:TenantTransaction,cards:FlashcardPublication['cards']){
 for(const card of cards){
  const row=(await tx.query<{version:string}>('SELECT confirm_generated_card_v1($1,$2) AS version',[card.cardId,card.versionId])).rows[0];
  if(row?.version!==card.versionId)throw Error('invalid_card_publication_result');
 }
}
