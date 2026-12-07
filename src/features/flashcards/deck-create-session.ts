import {localizedFetch as fetch} from '@/i18n/browser';
import {createDeck,VerifiedDeckTitleConflict,type DeckCreateRequest} from './deck-client';
type Pending=Omit<DeckCreateRequest,'signal'>;
type Scope=Pick<Pending,'workspaceId'|'learnerId'>;
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type Ports={storage:StoragePort;locks?:Pick<LockManager,'request'>;fetcher?:typeof fetch};
const fields=['workspaceId','learnerId','title','clientKey'] as const;

export function readPendingDeck(scope:Scope,storage:StoragePort):Pending|null{
  const key=storageKey(scope);let raw:string|null;
  try{raw=storage.getItem(key);}catch{throw new Error('deck_pending_unavailable');}
  if(raw===null)return null;
  let value:unknown;try{if(raw.length>4096)throw new Error();value=JSON.parse(raw);}catch{throw new Error('deck_pending_invalid');}
  if(!record(value)||value.schemaVersion!==1||Object.keys(value).some(key=>key!=='schemaVersion'&&!fields.includes(key as typeof fields[number])))throw new Error('deck_pending_invalid');
  const pending=validate(value);
  if(pending.workspaceId!==scope.workspaceId||pending.learnerId!==scope.learnerId)throw new Error('deck_pending_invalid');
  return pending;
}

/** Lock includes persistence, network acknowledgement and cleanup. Never generates a
 * retry key or discards a failed request. The stored title is the only content field. */
export async function submitDurableDeck(input:DeckCreateRequest,ports:Ports){
  input.signal?.throwIfAborted();
  const pending=validate({...input,title:typeof input.title==='string'?input.title.trim():input.title}),key=storageKey(pending);
  if(!ports.locks)throw new Error('deck_lock_unavailable');
  return ports.locks.request(`sushua.deck-create.v1:${pending.learnerId}:${pending.workspaceId}`,{ifAvailable:true},async lock=>{
    input.signal?.throwIfAborted();if(!lock)throw new Error('deck_request_busy');
    const previous=readPendingDeck(pending,ports.storage);
    if(previous&&fields.some(field=>previous[field]!==pending[field]))throw new Error('deck_pending_conflict');
    if(!previous){
      const raw=JSON.stringify({schemaVersion:1,...pending});
      try{ports.storage.setItem(key,raw);if(ports.storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('deck_pending_unavailable');}
    }
    const result=await createDeck({...pending,signal:input.signal},ports.fetcher);
    input.signal?.throwIfAborted();
    const current=readPendingDeck(pending,ports.storage);
    if(!current||fields.some(field=>current[field]!==pending[field]))throw new Error('deck_pending_conflict');
    try{ports.storage.removeItem(key);if(ports.storage.getItem(key)!==null)throw new Error();}catch{throw new Error('deck_pending_unavailable');}
    return result;
  });
}
/** Explicit recovery always resends the stored request, never creates a new one.
 * Only a request-bound committed rejection can retire an unsuccessful request. */
export async function reconcileDurableDeck(scope:Scope&{signal?:AbortSignal},ports:Ports){
  scope.signal?.throwIfAborted();const key=storageKey(scope);
  if(!ports.locks)throw new Error('deck_lock_unavailable');
  return ports.locks.request(`sushua.deck-create.v1:${scope.learnerId}:${scope.workspaceId}`,{ifAvailable:true},async lock=>{
    scope.signal?.throwIfAborted();if(!lock)throw new Error('deck_request_busy');
    const pending=readPendingDeck(scope,ports.storage);if(!pending)throw new Error('deck_pending_missing');
    let outcome:{status:'saved';deck:Awaited<ReturnType<typeof createDeck>>['deck'];replayed:boolean}|{status:'rejected';reason:'title_conflict'};
    try{outcome={status:'saved',...await createDeck({...pending,signal:scope.signal},ports.fetcher)};}
    catch(cause){if(!(cause instanceof VerifiedDeckTitleConflict))throw cause;outcome={status:'rejected',reason:'title_conflict'};}
    scope.signal?.throwIfAborted();
    const current=readPendingDeck(scope,ports.storage);
    if(!current||fields.some(field=>current[field]!==pending[field]))throw new Error('deck_pending_conflict');
    try{ports.storage.removeItem(key);if(ports.storage.getItem(key)!==null)throw new Error();}catch{throw new Error('deck_pending_unavailable');}
    return outcome;
  });
}
function storageKey(scope:Scope){
  if(!uuid(scope.learnerId)||!uuid(scope.workspaceId))throw new Error('deck_pending_invalid');
  return `sushua.deck-pending.v1:${scope.learnerId}:${scope.workspaceId}`;
}
function validate(value:unknown):Pending{
  if(!record(value)||!uuid(value.workspaceId)||!uuid(value.learnerId)||typeof value.title!=='string'||!value.title||value.title.trim()!==value.title
    ||[...value.title].length>200||/[\u0000-\u001f\u007f]/.test(value.title)||typeof value.clientKey!=='string'||!value.clientKey.trim()
    ||value.clientKey.trim()!==value.clientKey||value.clientKey.length>200)throw new Error('deck_pending_invalid');
  return {workspaceId:value.workspaceId,learnerId:value.learnerId,title:value.title,clientKey:value.clientKey};
}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
