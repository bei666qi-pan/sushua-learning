import type {VariantScope} from './variant-pending-store';

/** Hold across durable preparation and HTTP acknowledgement, or guarded cleanup. */
export async function withVariantRequestLock<T>(input:{locks?:Pick<LockManager,'request'>;scope:VariantScope;signal?:AbortSignal;action:()=>Promise<T>}):Promise<T>{
  input.signal?.throwIfAborted();
  const {learnerId,workspaceId,questionId,parentVersionId}=input.scope;
  if(![learnerId,workspaceId,questionId,parentVersionId].every(value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)))throw new Error('variant_pending_invalid');
  if(!input.locks)throw new Error('variant_lock_unavailable');
  return input.locks.request(`sushua.variant-request.v1:${learnerId}:${workspaceId}:${parentVersionId}`,{ifAvailable:true},async lock=>{
    input.signal?.throwIfAborted();
    if(!lock)throw new Error('variant_request_busy');
    return input.action();
  });
}
