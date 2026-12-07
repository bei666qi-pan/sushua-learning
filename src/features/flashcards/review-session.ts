import {localizedFetch as fetch} from '@/i18n/browser';
import {submitReview,type ReviewSubmission,type ReviewReceipt} from './review-client';
import {createReviewPendingStore} from './review-pending-store';

type Ports={storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>;locks?:Pick<LockManager,'request'>;fetcher?:typeof fetch};
type Reconciliation={status:'saved';receipt:ReviewReceipt}|{status:'rejected';code:'review_revision_conflict'|'review_card_version_conflict'};

/** No automatic retries. An uncertain response keeps the original durable request.
 * All preparation and cleanup for this scope must use this same exclusive lock. */
export async function submitDurableReview(input:ReviewSubmission,ports:Ports):Promise<ReviewReceipt>{
  const result=await transact(input,ports,false);
  if(result.status!=='saved')throw new Error(result.code);
  return result.receipt;
}

/** Explicit user recovery: re-send the unchanged pending request, never just clear it.
 * Retires only the browser marker, not server history and not an in-flight cancellation. */
export function reconcileDurableReview(input:ReviewSubmission,ports:Ports):Promise<Reconciliation>{
  return transact(input,ports,true);
}
async function transact(input:ReviewSubmission,ports:Ports,reconcile:boolean):Promise<Reconciliation>{
  input.signal?.throwIfAborted();
  if(!ports.locks)throw new Error('review_lock_unavailable');
  if(![input.learnerId,input.workspaceId].every(value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)))throw new Error('review_pending_invalid');
  return ports.locks.request(`sushua.review-request.v1:${input.learnerId}:${input.workspaceId}`,{ifAvailable:true},async lock=>{
    input.signal?.throwIfAborted();
    if(!lock)throw new Error('review_request_busy');
    const store=createReviewPendingStore(ports.storage);
    if(reconcile&&!store.read(input))throw new Error('review_pending_conflict');
    const pending=store.prepare(input);
    let receipt:ReviewReceipt;
    try{receipt=await submitReview({...pending,signal:input.signal},ports.fetcher);}
    catch(cause){
      input.signal?.throwIfAborted();
      const code=cause instanceof Error?cause.message:'';
      if(!reconcile||(code!=='review_revision_conflict'&&code!=='review_card_version_conflict'))throw cause;
      store.clear(pending,pending.clientKey);
      return {status:'rejected',code};
    }
    input.signal?.throwIfAborted();
    store.clear(pending,pending.clientKey);
    return {status:'saved',receipt};
  });
}
