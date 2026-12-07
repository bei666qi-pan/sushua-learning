import type {VariantStyle} from './variant-request';
export type VariantScope={learnerId:string;workspaceId:string;questionId:string;parentVersionId:string};
type Settings={difficultyDelta:-1|0|1;style:VariantStyle};
type Pending=VariantScope&Settings&{schemaVersion:1;idempotencyKey:string;jobId?:string};
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;

/** Metadata only. Stored consent never authorizes an automatic model request. */
export function createVariantPendingStore(storage:StoragePort){
  function storageKey(scope:VariantScope){
    if(![scope.learnerId,scope.workspaceId,scope.questionId,scope.parentVersionId].every(uuid))throw new Error('variant_pending_invalid');
    return `sushua.variant-pending.v1:${scope.learnerId}:${scope.workspaceId}:${scope.parentVersionId}`;
  }
  function read(scope:VariantScope):Pending|null{
    const key=storageKey(scope);let raw:string|null;
    try{raw=storage.getItem(key);}catch{throw new Error('variant_pending_unavailable');}
    if(raw===null)return null;
    let value:unknown;try{value=JSON.parse(raw);}catch{throw new Error('variant_pending_invalid');}
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('variant_pending_invalid');
    const row=value as Record<string,unknown>;
    if(row.schemaVersion!==1||row.learnerId!==scope.learnerId||row.workspaceId!==scope.workspaceId||row.questionId!==scope.questionId||row.parentVersionId!==scope.parentVersionId
      ||![-1,0,1].includes(row.difficultyDelta as number)||!['same_style','new_context'].includes(row.style as string)
      ||typeof row.idempotencyKey!=='string'||!row.idempotencyKey.trim()||row.idempotencyKey.length>200
      ||(row.jobId!==undefined&&!uuid(row.jobId))
      ||Object.keys(row).some(key=>!['schemaVersion','learnerId','workspaceId','questionId','parentVersionId','difficultyDelta','style','idempotencyKey','jobId'].includes(key)))throw new Error('variant_pending_invalid');
    return row as Pending;
  }
  return {read,
    prepare(scope:VariantScope,settings:Settings,idempotencyKey:string):Pending{
      const key=storageKey(scope);
      if(![-1,0,1].includes(settings.difficultyDelta)||!['same_style','new_context'].includes(settings.style)
        ||typeof idempotencyKey!=='string'||!idempotencyKey.trim()||idempotencyKey.length>200)throw new Error('variant_pending_invalid');
      const previous=read(scope);
      if(previous){
        if(previous.difficultyDelta!==settings.difficultyDelta||previous.style!==settings.style)throw new Error('variant_pending_conflict');
        return previous;
      }
      const value:Pending={schemaVersion:1,learnerId:scope.learnerId,workspaceId:scope.workspaceId,questionId:scope.questionId,parentVersionId:scope.parentVersionId,
        difficultyDelta:settings.difficultyDelta,style:settings.style,idempotencyKey};
      const raw=JSON.stringify(value);
      try{storage.setItem(key,raw);if(storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('variant_pending_unavailable');}
      return value;
    },
    accept(scope:VariantScope,idempotencyKey:string,jobId:string):Pending{
      const previous=read(scope);
      if(!previous||previous.idempotencyKey!==idempotencyKey||!uuid(jobId)||(previous.jobId&&previous.jobId!==jobId))throw new Error('variant_pending_conflict');
      const accepted={...previous,jobId},raw=JSON.stringify(accepted),key=storageKey(scope);
      try{storage.setItem(key,raw);if(storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('variant_pending_unavailable');}
      return accepted;
    },
    revise(scope:VariantScope,settings:Settings,idempotencyKey:string):Pending{
      const previous=read(scope);
      if(!previous||previous.jobId||previous.idempotencyKey!==idempotencyKey)throw new Error('variant_pending_conflict');
      if(![-1,0,1].includes(settings.difficultyDelta)||!['same_style','new_context'].includes(settings.style))throw new Error('variant_pending_invalid');
      // Never mint a fresh key: a previously accepted request must conflict, not duplicate.
      const revised:Pending={...previous,difficultyDelta:settings.difficultyDelta,style:settings.style};
      const raw=JSON.stringify(revised),key=storageKey(scope);
      try{storage.setItem(key,raw);if(storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('variant_pending_unavailable');}
      return revised;
    },
    clear(scope:VariantScope,idempotencyKey:string){
      const previous=read(scope);if(!previous)return;
      if(previous.idempotencyKey!==idempotencyKey)throw new Error('variant_pending_conflict');
      try{storage.removeItem(storageKey(scope));if(storage.getItem(storageKey(scope))!==null)throw new Error();}catch{throw new Error('variant_pending_unavailable');}
    },
  };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
