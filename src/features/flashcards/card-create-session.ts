import {localizedFetch as fetch} from '@/i18n/browser';
import {createManualCard,normalizeCardCreation,type CardCreateRequest} from './card-create-client';
type Pending=Omit<CardCreateRequest,'signal'>;
type Scope=Pick<Pending,'workspaceId'|'learnerId'|'deckId'>;
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type Ports={storage:StoragePort;locks?:Pick<LockManager,'request'>;fetcher?:typeof fetch};
const fields=['workspaceId','learnerId','deckId','clientKey','front','back'] as const;
export function readPendingCard(scope:Scope,storage:StoragePort):Pending|null{
  const key=storageKey(scope);let raw:string|null;
  try{raw=storage.getItem(key);}catch{throw new Error('card_pending_unavailable');}
  if(raw===null)return null;
  try{
    if(raw.length>262144)throw new Error();
    const value=JSON.parse(raw);
    if(!value||typeof value!=='object'||Array.isArray(value)||value.schemaVersion!==1
      ||Object.keys(value).some(key=>key!=='schemaVersion'&&!fields.includes(key as typeof fields[number])))throw new Error();
    const pending=normalizeCardCreation(value);
    if(fields.some(field=>pending[field]!==value[field])||pending.workspaceId!==scope.workspaceId||pending.learnerId!==scope.learnerId||pending.deckId!==scope.deckId)throw new Error();
    return pending;
  }catch{throw new Error('card_pending_invalid');}
}
/** Retain only the unfinished card request; remove only after a validated receipt.
 * Errors never discard text or create a replacement idempotency key. */
export async function submitDurableCard(input:CardCreateRequest,ports:Ports){
  input.signal?.throwIfAborted();const pending=normalizeCardCreation(input),key=storageKey(pending);
  if(!ports.locks)throw new Error('card_lock_unavailable');
  return ports.locks.request(`sushua.card-create.v1:${pending.learnerId}:${pending.workspaceId}:${pending.deckId}`,{ifAvailable:true},async lock=>{
    input.signal?.throwIfAborted();if(!lock)throw new Error('card_request_busy');
    const previous=readPendingCard(pending,ports.storage);
    if(previous&&fields.some(field=>previous[field]!==pending[field]))throw new Error('card_pending_conflict');
    if(!previous){
      const raw=JSON.stringify({schemaVersion:1,...pending});
      try{ports.storage.setItem(key,raw);if(ports.storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('card_pending_unavailable');}
    }
    const result=await createManualCard({...pending,signal:input.signal},ports.fetcher);input.signal?.throwIfAborted();
    const current=readPendingCard(pending,ports.storage);
    if(!current||fields.some(field=>current[field]!==pending[field]))throw new Error('card_pending_conflict');
    try{ports.storage.removeItem(key);if(ports.storage.getItem(key)!==null)throw new Error();}catch{throw new Error('card_pending_unavailable');}
    return result;
  });
}
function storageKey(scope:Scope){
  if(![scope.workspaceId,scope.deckId,scope.learnerId].every(value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)))throw new Error('card_pending_invalid');
  return `sushua.card-pending.v1:${scope.learnerId}:${scope.workspaceId}:${scope.deckId}`;
}
