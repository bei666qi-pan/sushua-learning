import {registerGenerationInputs,prepareGenerationOutput} from '@/features/energy/server';
import type {GenerationDifficulty} from '../generation/difficulty';
import type {ModelProvider} from '../ai/model-provider';
import {JobExecutionError,type JobHandler} from '../jobs/bullmq-job-worker';
import {generateMaterialFlashcards} from './material-generation';

export type FlashcardGenerationInput={jobId:string;workspaceId:string;learnerId:string;deckId:string;requestedCount:number;difficulty?:GenerationDifficulty;sources:Array<{id:string;text:string;uncertainTerms?:string[]}>};
export type FlashcardGenerationResult=Awaited<ReturnType<typeof generateMaterialFlashcards>>;
export type FlashcardPublication={generationId:string;cards:Array<{cardId:string;versionId:string}>};

/** Redis carries only a job reference. The loader supplies the persisted,
 * authorized source snapshot; publication must atomically record the result
 * and AI usage, fence the attempt, and replay the same card IDs on retry. */
export function createFlashcardGenerationWorkerHandler(input:{
 load(jobId:string):Promise<FlashcardGenerationInput>;
 recover?(context:{jobId:string;expectedAttempt:number;workspaceId:string;learnerId:string}):Promise<FlashcardPublication|null>;
 model(context:{jobId:string;expectedAttempt:number}):ModelProvider;
 publishBatch(input:{jobId:string;expectedAttempt:number;source:FlashcardGenerationInput;result:FlashcardGenerationResult}):Promise<FlashcardPublication>;
}):JobHandler{
 return async({job,signal,reportProgress})=>{
  signal.throwIfAborted();
  if(job.type!=='flashcards.generate'||job.state!=='running'||!job.learnerId)throw mismatch();
  const source=await input.load(job.id);
  if(source.jobId!==job.id||source.workspaceId!==job.workspaceId||source.learnerId!==job.learnerId||source.deckId!==job.resourceId)throw mismatch();
  signal.throwIfAborted();
  registerGenerationInputs(source.sources);
  const prior=await input.recover?.({jobId:job.id,expectedAttempt:job.attempt,workspaceId:job.workspaceId,learnerId:job.learnerId});
  signal.throwIfAborted();
  if(prior)return complete(prior);
  await reportProgress({phase:'flashcard_generation',percent:10,messageCode:'flashcard_sources_loaded'});
  await prepareGenerationOutput(Math.max(1500,source.requestedCount*800));
  const result=await generateMaterialFlashcards({model:input.model({jobId:job.id,expectedAttempt:job.attempt}),sources:source.sources,count:source.requestedCount,difficulty:source.difficulty,signal});
  signal.throwIfAborted();
  // Publication includes empty/partial generation receipts so usage is not lost.
  await reportProgress({phase:'flashcard_generation',percent:80,messageCode:'flashcard_drafts_generated'});
  const saved=await input.publishBatch({jobId:job.id,expectedAttempt:job.attempt,source,result});
  if(saved.cards.length!==result.cards.length)throw new JobExecutionError('flashcard_publication_mismatch',{retryable:false});
  return complete(saved);
  async function complete(saved:FlashcardPublication){
  signal.throwIfAborted();
  if(!saved.cards.length)throw new JobExecutionError('insufficient_grounding',{retryable:false});
  const checkpoint={generationId:saved.generationId,cardIds:saved.cards.map(c=>c.cardId),cardVersionIds:saved.cards.map(c=>c.versionId),publishedCount:saved.cards.length,requestedCount:source.requestedCount};
  await reportProgress({phase:'flashcard_generation',percent:100,current:saved.cards.length,total:source.requestedCount,messageCode:'flashcard_drafts_saved'},checkpoint);
  return {checkpoint,...(saved.cards.length<source.requestedCount?{completion:'partially_succeeded' as const}:{})};
  }
 };
}
function mismatch(){return new JobExecutionError('flashcard_generation_target_mismatch',{retryable:false});}
