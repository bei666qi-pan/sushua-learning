import {localizedFetch as fetch} from '@/i18n/browser';
import {reviewScopeQuery,sameReviewScope,type ReviewScope} from '../courses/review-scope';
import type {DueReview} from './review-due-module';
import type {ReviewRating} from './fsrs-adapter';

export type ReviewQueueRequest={scope?:ReviewScope;workspaceId:string;queue:'due'|'new';flashcardId?:string;learnerId?:string;deckId?:string;asOf?:string;cursor?:string;limit?:number;signal?:AbortSignal};
export type ReviewQueue={learnerId:string;asOf:string;items:DueReview[];workspaceIds?:string[];returnHref?:string;nextCursor?:string};
export type ReviewSubmission={reviewScope?:ReviewScope;learnerId:string;workspaceId:string;flashcardId:string;flashcardVersionId:string;
  baseRevision:number;clientKey:string;rating:ReviewRating;reviewedAt:string;signal?:AbortSignal};
export type ReviewReceipt={logId:string;revision:number;due:string;reviewedAt:string;replayed:boolean};
const ratings=['again','hard','good','easy'] as const;

/** Browser boundary only: this file must not import the server FSRS implementation at runtime. */
export async function readReviewQueue(input:ReviewQueueRequest,fetcher:typeof fetch=fetch):Promise<ReviewQueue>{
  const limit=input.limit??20;
  if(!uuid(input.workspaceId)||(input.learnerId!==undefined&&!uuid(input.learnerId))||(input.deckId!==undefined&&!uuid(input.deckId))
    ||(input.flashcardId!==undefined&&!uuid(input.flashcardId))||!['due','new'].includes(input.queue)||!integer(limit,1,100)||(input.asOf!==undefined&&!iso(input.asOf))
    ||(input.cursor!==undefined&&(!cursor(input.cursor)||!input.asOf||!input.learnerId)))throw new Error('invalid_review_query');
  const query=new URLSearchParams({workspace_id:input.workspaceId,queue:input.queue,limit:String(limit)});
  if(input.scope)for(const [key,value] of reviewScopeQuery(input.scope))query.set(key,value);
  if(input.flashcardId)query.set('flashcard_id',input.flashcardId);
  if(input.deckId)query.set('deck_id',input.deckId);if(input.asOf)query.set('as_of',input.asOf);if(input.cursor)query.set('cursor',input.cursor);
  const body=await request('/api/v1/reviews/due?'+query,{cache:'no-store',signal:input.signal,
    headers:input.learnerId?{'x-sushua-learner-id':input.learnerId}:{}},fetcher);
  if(!record(body)||!envelope(body)||!record(body.data)||!record(body.meta)||!uuid(body.meta.learner_id)
    ||body.meta.workspace_id!==input.workspaceId||body.meta.queue!==input.queue||!iso(body.meta.as_of)
    ||(input.learnerId!==undefined&&body.meta.learner_id!==input.learnerId)||(input.asOf!==undefined&&body.meta.as_of!==input.asOf)
    ||!Array.isArray(body.data.items)||body.data.items.length>limit||(body.data.next_cursor!==undefined&&!cursor(body.data.next_cursor)))throw new Error('invalid_review_list');
  const workspaceIds=input.scope?body.meta.workspace_ids:[input.workspaceId];
  if(!Array.isArray(workspaceIds)||!workspaceIds.every(uuid)||input.scope&&!sameReviewScope(body.meta.review_scope as ReviewScope,input.scope))throw Error('invalid_review_list');
  const returnHref=body.meta.return_href;
  if(returnHref!==undefined){if(!input.scope||typeof returnHref!=='string'||!returnHref.startsWith('/')||returnHref.startsWith('//'))throw Error('invalid_review_list');const target=new URL(returnHref,'http://review.local');if(target.origin!=='http://review.local'||![`/courses/${input.scope.courseId}`,`/classroom/${input.scope.contentId}`].includes(target.pathname))throw Error('invalid_review_list');}
  const items=body.data.items.map(item=>parseCard(item,input,workspaceIds));
  if(new Set(items.map(item=>item.flashcardId)).size!==items.length)throw new Error('invalid_review_list');
  return {learnerId:body.meta.learner_id,...(input.scope?{workspaceIds,...(typeof returnHref==='string'?{returnHref}:{})}:{}),asOf:body.meta.as_of,items,...(body.data.next_cursor?{nextCursor:body.data.next_cursor as string}:{})};
}

/** Caller owns the durable key and timestamp; retries must pass this unchanged object. */
export async function submitReview(input:ReviewSubmission,fetcher:typeof fetch=fetch):Promise<ReviewReceipt>{
  if(![input.learnerId,input.workspaceId,input.flashcardId,input.flashcardVersionId].every(uuid)||!integer(input.baseRevision,0,Number.MAX_SAFE_INTEGER-1)
    ||!key(input.clientKey)||!ratings.includes(input.rating)||!iso(input.reviewedAt))throw new Error('invalid_review_request');
  const body=await request('/api/v1/reviews',{method:'POST',cache:'no-store',signal:input.signal,
    headers:{'content-type':'application/json','idempotency-key':input.clientKey,'x-sushua-learner-id':input.learnerId},
    body:JSON.stringify({workspace_id:input.workspaceId,flashcard_id:input.flashcardId,flashcard_version_id:input.flashcardVersionId,
      base_revision:input.baseRevision,rating:input.rating,reviewed_at:input.reviewedAt})},fetcher);
  const data=record(body)?body.data:undefined,meta=record(body)?body.meta:undefined;
  if(!envelope(body)||!record(data)||!record(meta)||meta.learner_id!==input.learnerId||typeof meta.idempotent_replay!=='boolean'
    ||!uuid(data.log_id)||data.workspace_id!==input.workspaceId||data.flashcard_id!==input.flashcardId
    ||data.flashcard_version_id!==input.flashcardVersionId||data.revision!==input.baseRevision+1||!validEvidence(data.evidence,input))throw new Error('invalid_review_acknowledgement');
  const evidence=data.evidence as {after:{due:string}};
  return {logId:data.log_id,revision:data.revision as number,due:evidence.after.due,reviewedAt:input.reviewedAt,replayed:meta.idempotent_replay};
}

function parseCard(value:unknown,input:ReviewQueueRequest,workspaceIds:string[]):DueReview{
  if(!record(value)||!uuid(value.workspaceId)||!workspaceIds.includes(value.workspaceId)||![value.flashcardId,value.flashcardVersionId,value.deckId].every(uuid)
    ||(input.deckId!==undefined&&value.deckId!==input.deckId)||!['basic','cloze','formula'].includes(value.type as string)
    ||!text(value.front,20000)||!text(value.back,20000)||!integer(value.revision,0,Number.MAX_SAFE_INTEGER)||!integer(value.state,0,3)
    ||(input.queue==='new'?(value.due!==null||value.state!==0):(!iso(value.due)||value.state===0))
    ||(value.formulaLatex!==null&&!text(value.formulaLatex,20000))
    ||(value.cloze!==null&&!record(value.cloze)&&!Array.isArray(value.cloze))||!Array.isArray(value.sourceRefs))throw new Error('invalid_review_list');
  const sourceRefs=value.sourceRefs.map(source=>{
    if(!record(source)||!uuid(source.blockId)||!uuid(source.documentVersionId)||!hash(source.sourceHash))throw new Error('invalid_review_list');
    return {blockId:source.blockId,documentVersionId:source.documentVersionId,sourceHash:source.sourceHash};
  });
  return {workspaceId:value.workspaceId as string,flashcardId:value.flashcardId as string,flashcardVersionId:value.flashcardVersionId as string,deckId:value.deckId as string,
    type:value.type as string,front:value.front as string,back:value.back as string,cloze:value.cloze,formulaLatex:value.formulaLatex as string|null,
    revision:value.revision as number,state:value.state as number,due:value.due as string|null,sourceRefs};
}
function validEvidence(value:unknown,input:ReviewSubmission):boolean{
  if(!record(value)||value.schemaVersion!==1||!text(value.fsrsVersion,100)||!hash(value.parametersHash)||!record(value.parameters)
    ||value.rating!==input.rating||value.reviewedAt!==input.reviewedAt||!cardState(value.before)||!cardState(value.after)||!record(value.schedulerLog))return false;
  const before=value.before,after=value.after,log=value.schedulerLog;
  return after.reps===(before.reps as number)+1&&after.last_review===input.reviewedAt&&after.state!==0
    &&Date.parse(after.due as string)>Date.parse(input.reviewedAt)&&log.rating===ratings.indexOf(input.rating)+1
    &&log.review===input.reviewedAt&&log.state===before.state&&iso(log.due)
    &&['stability','difficulty','elapsed_days','last_elapsed_days','scheduled_days','learning_steps'].every(field=>finite(log[field],0,Number.MAX_SAFE_INTEGER));
}
function cardState(value:unknown):value is Record<string,unknown>{
  return record(value)&&iso(value.due)&&finite(value.stability,0,36500)&&finite(value.difficulty,0,10)
    &&['reps','lapses','elapsed_days','scheduled_days','learning_steps'].every(field=>integer(value[field],0,Number.MAX_SAFE_INTEGER))
    &&integer(value.state,0,3)&&(value.lapses as number)<=(value.reps as number)
    &&(value.last_review===undefined||iso(value.last_review));
}
async function request(url:string,init:RequestInit,fetcher:typeof fetch):Promise<unknown>{
  init.signal?.throwIfAborted();let response:Response,body:unknown;
  try{response=await fetcher(url,{...init,credentials:'same-origin'});body=await response.json();}
  catch{init.signal?.throwIfAborted();throw new Error('review_unavailable');}
  init.signal?.throwIfAborted();
  if(response.status!==200){
    const code=record(body)&&record(body.error)?body.error.code:undefined;
    const allowed:Record<number,string[]>={400:['invalid_review_time','invalid_review_request','invalid_review_query','invalid_review_cursor','invalid_review_limit'],
      403:['origin_not_allowed'],404:['not_found'],409:['learner_identity_changed','review_revision_conflict','review_card_version_conflict','review_scheduler_version_conflict','idempotency_conflict']};
    throw new Error(typeof code==='string'&&allowed[response.status]?.includes(code)?code:'review_unavailable');
  }
  return body;
}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function iso(value:unknown):value is string{return typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
function finite(value:unknown,min:number,max:number):value is number{return typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;}
function integer(value:unknown,min:number,max:number):value is number{return finite(value,min,max)&&Number.isSafeInteger(value);}
function text(value:unknown,max:number):value is string{return typeof value==='string'&&value.trim().length>0&&value.length<=max;}
function key(value:unknown):value is string{return text(value,200)&&value.trim()===value;}
function hash(value:unknown):value is string{return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);}
function cursor(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=2048&&/^[A-Za-z0-9_-]+$/.test(value);}
function envelope(value:unknown){return record(value)&&record(value.meta)&&value.meta.schema_version==='sushua.api.v1'&&uuid(value.meta.request_id);}
