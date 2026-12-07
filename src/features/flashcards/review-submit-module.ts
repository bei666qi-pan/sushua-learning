import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {createFsrsScheduler,type ReviewCard,type ReviewEvidence,type ReviewRating} from './fsrs-adapter';

type Request={workspaceId:string;flashcardId:string;flashcardVersionId:string;baseRevision:number;clientKey:string;rating:ReviewRating;reviewedAt:string};
type Result={status:'created'|'replayed';logId:string;revision:number;evidence:ReviewEvidence};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ratingNames=['again','hard','good','easy'] as const;

/** No caller-supplied FSRS state. The service reads facts and computes the evidence itself. */
export function createReviewSubmitModule(runtime:PostgresRuntime){
  const scheduler=createFsrsScheduler();
  return {async submit(actor:{learnerId:string},request:Request):Promise<Result>{
    if(!request||![actor.learnerId,request.workspaceId,request.flashcardId,request.flashcardVersionId].every(id=>typeof id==='string'&&uuid.test(id))
      ||!Number.isSafeInteger(request.baseRevision)||request.baseRevision<0
      ||typeof request.clientKey!=='string'||request.clientKey.trim()!==request.clientKey||request.clientKey.length<1||request.clientKey.length>200
      ||!ratingNames.includes(request.rating))throw new Error('invalid_review_request');
    const initial=scheduler.create(request.reviewedAt);
    const reviewedAt=initial.due;
    if(new Date(reviewedAt).getTime()>Date.now()+300000)throw new Error('invalid_review_time');
    const requestHash=createHash('sha256').update(JSON.stringify({workspaceId:request.workspaceId,card:request.flashcardId,
      version:request.flashcardVersionId,baseRevision:request.baseRevision,rating:request.rating,reviewedAt})).digest('hex');
    return runtime.withTenant({...actor,workspaceId:request.workspaceId},async({query})=>{
      const card=(await query<{current_version_id:string;status:string}>(
        'SELECT current_version_id,status FROM flashcards WHERE id=$1 AND workspace_id=$2 AND app_learning_workspace_active(workspace_id)',
        [request.flashcardId,request.workspaceId])).rows[0];
      if(!card)throw new Error('review_card_not_found');
      const previous=(await query('SELECT id FROM review_logs WHERE learner_id=$1 AND client_key=$2',[actor.learnerId,request.clientKey])).rows[0];
      let evidence:ReviewEvidence|null=null;
      if(!previous){
        if(card.status!=='ready'||card.current_version_id!==request.flashcardVersionId)throw new Error('review_card_version_conflict');
        const stored=(await query<Omit<ReviewCard,'due'|'last_review'>&{revision:number;due:Date;last_review:Date|null;fsrs_version:string;parameters_hash:string}>(
          'SELECT revision,due,last_review,stability,difficulty,elapsed_days,scheduled_days,learning_steps,reps,lapses,state,fsrs_version,parameters_hash FROM review_states WHERE learner_id=$1 AND flashcard_id=$2',
          [actor.learnerId,request.flashcardId])).rows[0];
        if((stored?.revision??0)!==request.baseRevision)throw new Error('review_revision_conflict');
        let before=initial;
        if(stored){
          before={due:stored.due.toISOString(),stability:stored.stability,difficulty:stored.difficulty,
            elapsed_days:stored.elapsed_days,scheduled_days:stored.scheduled_days,learning_steps:stored.learning_steps,
            reps:stored.reps,lapses:stored.lapses,state:stored.state,
            ...(stored.last_review?{last_review:stored.last_review.toISOString()}:{})};
        }
        evidence=scheduler.review(before,{rating:request.rating,reviewedAt});
        if(stored&&(stored.fsrs_version!==evidence.fsrsVersion||stored.parameters_hash!==evidence.parametersHash))throw new Error('review_scheduler_version_conflict');
      }
      const result=(await query<{result:{status:'created'|'replayed';log:Record<string,unknown>}}>(
        'SELECT commit_review_v1($1,$2,$3,$4,$5,$6,$7::jsonb) AS result',
        [uuidv7(),request.flashcardId,request.flashcardVersionId,request.clientKey,requestHash,request.baseRevision,evidence?JSON.stringify(evidence):null])).rows[0]?.result;
      if(!result||!['created','replayed'].includes(result.status))throw new Error('invalid_review_commit_result');
      const log=result.log;
      if(typeof log.id!=='string'||!Number.isSafeInteger(log.revision)||!ratingNames[Number(log.rating)-1])throw new Error('invalid_review_commit_result');
      const saved:ReviewEvidence={schemaVersion:1,fsrsVersion:log.fsrs_version as string,parameters:log.parameters as ReviewEvidence['parameters'],
        parametersHash:log.parameters_hash as string,rating:ratingNames[Number(log.rating)-1],reviewedAt:new Date(log.reviewed_at as string).toISOString(),
        before:log.before_state as ReviewCard,after:log.after_state as ReviewCard,schedulerLog:log.scheduler_log as ReviewEvidence['schedulerLog']};
      scheduler.replay(saved.before,[saved]);
      return {status:result.status,logId:log.id,revision:log.revision as number,evidence:saved};
    });
  }};
}
