import {currentGenerationLocale} from '@/i18n/generation';
import {assertCapacityAvailable} from '../capacity/server';
import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
import {v7 as uuidv7} from 'uuid';
import {createHash} from 'node:crypto';
import {parseJobEnvelope} from '@sushua/job-contracts';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {FlashcardGenerationInput} from './generation-worker-handler';
import {requireSiteOrTaskConsent} from '../ai/site-consent';

export function createFlashcardGenerationRequestModule(runtime:PostgresRuntime){
 return {
  async schedule(actor:{workspaceId:string;learnerId:string},input:{deckId:string;documentVersionId:string;requestedCount:number;difficulty?:GenerationDifficulty;consent?:boolean;idempotencyKey:string;budget:{maxCostFen?:number;maxTokens?:number}}){
   if(![actor?.workspaceId,actor?.learnerId,input?.deckId,input?.documentVersionId].every(uuid)
    ||!Number.isInteger(input.requestedCount)||input.requestedCount<1||input.requestedCount>50)throw new Error('invalid_flashcard_request');
   if(input.difficulty!==undefined&&!isGenerationDifficulty(input.difficulty))throw Error("invalid_generation_difficulty");
   if(input.consent!==undefined&&typeof input.consent!=='boolean')throw new Error('invalid_flashcard_request');
   const candidate=parseJobEnvelope({schemaVersion:1,id:uuidv7(),type:'flashcards.generate',workspaceId:actor.workspaceId,learnerId:actor.learnerId,
    resourceId:input.deckId,idempotencyKey:input.idempotencyKey,traceId:uuidv7(),requestedAt:new Date().toISOString(),priority:0,budget:input.budget});
   const hash=createHash('sha256').update(JSON.stringify([...(currentGenerationLocale() !== "zh-CN" ? [currentGenerationLocale()] : []),input.deckId,input.documentVersionId,input.requestedCount,true,candidate.budget.maxCostFen??null,candidate.budget.maxTokens??null,...(input.difficulty===undefined?[]:[input.difficulty])])).digest('hex');
   await assertCapacityAvailable();
   return runtime.withTenant(actor,async(transaction)=>{
    await requireSiteOrTaskConsent(transaction,actor.learnerId,input.consent);
    const {query}=transaction;
    const receipt=(await query<{result:{status:'created'|'replayed';job:Record<string,unknown>}}>(
     'SELECT submit_job_v1($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12) AS result',
     [candidate.id,input.deckId,candidate.type,actor.workspaceId,input.idempotencyKey,hash,0,JSON.stringify(candidate.budget),3,candidate.traceId,actor.learnerId,candidate.requestedAt])).rows[0]?.result;
    if(!receipt||!['created','replayed'].includes(receipt.status))throw new Error('flashcard_schedule_failed');
    const row=receipt.job;
    const job=parseJobEnvelope({schemaVersion:row.schema_version,id:row.id,type:row.type,workspaceId:row.workspace_id,learnerId:row.learner_id,
     resourceId:row.resource_id,idempotencyKey:row.idempotency_key,traceId:row.trace_id,requestedAt:new Date(String(row.requested_at)).toISOString(),priority:row.priority,budget:row.budget});
    if(receipt.status==='created')await query('SELECT prepare_flashcard_generation_v1($1,$2,$3,$4,$5)',[job.id,input.deckId,input.documentVersionId,input.requestedCount,true]);
    if(receipt.status==='created'&&input.difficulty!==undefined)await query("SELECT set_generation_difficulty_v1($1,$2)",[job.id,input.difficulty]);
    return {status:receipt.status,job};
   });
  },
  async prepare(actor:{workspaceId:string;learnerId:string},input:{jobId:string;deckId:string;documentVersionId:string;requestedCount:number;difficulty?:GenerationDifficulty;consent?:boolean}){
   if(![actor?.workspaceId,actor?.learnerId,input?.jobId,input?.deckId,input?.documentVersionId].every(uuid)
    ||!Number.isInteger(input.requestedCount)||input.requestedCount<1||input.requestedCount>50)throw new Error('invalid_flashcard_request');
   if(input.difficulty!==undefined&&!isGenerationDifficulty(input.difficulty))throw Error("invalid_generation_difficulty");
   if(input.consent!==undefined&&typeof input.consent!=='boolean')throw new Error('invalid_flashcard_request');
   return runtime.withTenant(actor,async(transaction)=>{
    await requireSiteOrTaskConsent(transaction,actor.learnerId);
    const {query}=transaction;
    await query('SELECT prepare_flashcard_generation_v1($1,$2,$3,$4,$5)',[input.jobId,input.deckId,input.documentVersionId,input.requestedCount,true]);
    if(input.difficulty!==undefined)await query("SELECT set_generation_difficulty_v1($1,$2)",[input.jobId,input.difficulty]);
    return {jobId:input.jobId};
   });
  },
  async load(jobId:string):Promise<FlashcardGenerationInput>{
   if(!uuid(jobId))throw new Error('invalid_flashcard_request');
   return runtime.withTenant({learnerId:uuidv7()},async({query})=>{
    const result=(await query<{result:FlashcardGenerationInput}>('SELECT load_flashcard_generation_v1($1) AS result',[jobId])).rows[0]?.result;
    if(!result||(result.difficulty!==undefined&&!isGenerationDifficulty(result.difficulty))||result.jobId!==jobId||![result.workspaceId,result.learnerId,result.deckId].every(uuid)
     ||!Number.isInteger(result.requestedCount)||result.requestedCount<1||result.requestedCount>50||!Array.isArray(result.sources)
     ||!result.sources.length||result.sources.some(s=>!uuid(s.id)||typeof s.text!=='string'||!s.text.trim())
     ||result.sources.reduce((n,s)=>n+s.text.length,0)>20000)throw new Error('invalid_flashcard_sources');
    return result;
   });
  },
 };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
