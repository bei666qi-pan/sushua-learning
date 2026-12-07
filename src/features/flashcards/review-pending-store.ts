import {parseReviewScope,reviewScopeQuery,sameReviewScope,type ReviewScope} from '../courses/review-scope';
import type {ReviewSubmission} from './review-client';

type Pending=Omit<ReviewSubmission,'signal'>;
type Scope=Pick<Pending,'learnerId'|'workspaceId'>;
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
const fields=['learnerId','workspaceId','flashcardId','flashcardVersionId','baseRevision','clientKey','rating','reviewedAt','reviewScope'] as const;

/** One unresolved rating per learner/workspace. Call under a cross-tab lock;
 * localStorage itself does not provide compare-and-swap. Contains no card text.
 * Clearing is reserved for a verified receipt or an explicit rejected-request flow. */
export function createReviewPendingStore(storage:StoragePort){
  function storageKey(scope:Scope){
    if(!uuid(scope.learnerId)||!uuid(scope.workspaceId))throw new Error('review_pending_invalid');
    return `sushua.review-pending.v1:${scope.learnerId}:${scope.workspaceId}`;
  }
  function read(scope:Scope):Pending|null{
    const key=storageKey(scope);let raw:string|null;
    try{raw=storage.getItem(key);}catch{throw new Error('review_pending_unavailable');}
    if(raw===null)return null;
    let value:unknown;try{value=JSON.parse(raw);}catch{throw new Error('review_pending_invalid');}
    if(!record(value)||value.schemaVersion!==1||Object.keys(value).some(key=>key!=='schemaVersion'&&!fields.includes(key as typeof fields[number])))throw new Error('review_pending_invalid');
    const pending=validate(value);
    if(pending.learnerId!==scope.learnerId||pending.workspaceId!==scope.workspaceId)throw new Error('review_pending_invalid');
    return pending;
  }
  return {read,
    prepare(input:Pending):Pending{
      const pending=validate(input),key=storageKey(pending),previous=read(pending);
      if(previous){
        if(fields.some(field=>(field==='reviewScope'?!sameReviewScope(previous.reviewScope,pending.reviewScope):previous[field]!==pending[field])))throw new Error('review_pending_conflict');
        return previous;
      }
      const raw=JSON.stringify({schemaVersion:1,...pending});
      try{storage.setItem(key,raw);if(storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('review_pending_unavailable');}
      return pending;
    },
    clear(scope:Scope,clientKey:string){
      const previous=read(scope);if(!previous)return;
      if(previous.clientKey!==clientKey)throw new Error('review_pending_conflict');
      const key=storageKey(scope);
      try{storage.removeItem(key);if(storage.getItem(key)!==null)throw new Error();}catch{throw new Error('review_pending_unavailable');}
    },
  };
}
function validate(value:unknown):Pending{
  if(!record(value)||![value.learnerId,value.workspaceId,value.flashcardId,value.flashcardVersionId].every(uuid)
    ||typeof value.baseRevision!=='number'||!Number.isSafeInteger(value.baseRevision)||value.baseRevision<0||value.baseRevision>=Number.MAX_SAFE_INTEGER
    ||typeof value.clientKey!=='string'||!value.clientKey.trim()||value.clientKey.trim()!==value.clientKey||value.clientKey.length>200
    ||!['again','hard','good','easy'].includes(value.rating as string)||typeof value.reviewedAt!=='string'
    ||!Number.isFinite(Date.parse(value.reviewedAt))||new Date(value.reviewedAt).toISOString()!==value.reviewedAt)throw new Error('review_pending_invalid');
  if(value.reviewScope!==undefined){try{const scope=value.reviewScope as ReviewScope;if(!sameReviewScope(parseReviewScope(reviewScopeQuery(scope)),scope))throw Error();}catch{throw Error('review_pending_invalid');}}
  return Object.fromEntries(fields.filter(field=>value[field]!==undefined).map(field=>[field,value[field]])) as Pending;
}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function uuid(value:unknown){return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
