import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
export type MaterialCardScope={learnerId:string;workspaceId:string;documentVersionId:string};
type Settings={deckId:string;count:number;difficulty?:GenerationDifficulty;key:string};
export type MaterialCardPending=MaterialCardScope&Settings&{schemaVersion:1;jobId?:string};
type StoragePort=Pick<Storage,'getItem'|'setItem'>&Partial<Pick<Storage,'removeItem'>>;

/** Metadata only. Restoring a pending request never grants consent to call AI. */
export function createMaterialCardPendingStore(storage:StoragePort){
 function storageKey(scope:MaterialCardScope){
  if(![scope.learnerId,scope.workspaceId,scope.documentVersionId].every(uuid))throw new Error('material_pending_invalid');
  return `sushua.material-cards.v1:${scope.learnerId}:${scope.workspaceId}:${scope.documentVersionId}`;
 }
 function validSettings(row:Settings){return (row.difficulty===undefined||isGenerationDifficulty(row.difficulty))&&uuid(row.deckId)&&Number.isInteger(row.count)&&row.count>=1&&row.count<=50&&typeof row.key==='string'&&!!row.key.trim()&&row.key.length<=200;}
 function read(scope:MaterialCardScope):MaterialCardPending|null{
  let raw:string|null;try{raw=storage.getItem(storageKey(scope));}catch{throw new Error('material_pending_unavailable');}
  if(raw===null)return null;
  let row:MaterialCardPending;try{row=JSON.parse(raw);}catch{throw new Error('material_pending_invalid');}
  if(!row||typeof row!=='object'||Array.isArray(row)||row.schemaVersion!==1||row.learnerId!==scope.learnerId||row.workspaceId!==scope.workspaceId||row.documentVersionId!==scope.documentVersionId
    ||!validSettings(row)||(row.jobId!==undefined&&!uuid(row.jobId))||Object.keys(row).some(k=>!['schemaVersion','learnerId','workspaceId','documentVersionId','deckId','count','difficulty','key','jobId'].includes(k)))throw new Error('material_pending_invalid');
  return row;
 }
 function save(scope:MaterialCardScope,value:MaterialCardPending){
  const key=storageKey(scope),raw=JSON.stringify(value);
  try{storage.setItem(key,raw);if(storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('material_pending_unavailable');}
  return value;
 }
 return {read,
  retireConfirmed(scope:MaterialCardScope,key:string,jobId:string){
   const old=read(scope);if(!old)return;
   if(old.key!==key||old.jobId!==jobId)throw new Error('material_pending_conflict');
   if(!storage.removeItem)throw new Error('material_pending_unavailable');
   try{storage.removeItem(storageKey(scope));if(storage.getItem(storageKey(scope))!==null)throw new Error();}catch{throw new Error('material_pending_unavailable');}
  },
  prepare(scope:MaterialCardScope,settings:Settings){
   if(!validSettings(settings))throw new Error('material_pending_invalid');
   const old=read(scope);
   if(old){if(old.deckId!==settings.deckId||old.count!==settings.count||old.difficulty!==settings.difficulty)throw new Error('material_pending_conflict');return old;}
   return save(scope,{schemaVersion:1,...scope,deckId:settings.deckId,count:settings.count,...(settings.difficulty===undefined?{}:{difficulty:settings.difficulty}),key:settings.key});
  },
  accept(scope:MaterialCardScope,key:string,jobId:string){
   const old=read(scope);
   if(!old||old.key!==key||(old.jobId&&old.jobId!==jobId))throw new Error('material_pending_conflict');
   if(!uuid(jobId))throw new Error('material_pending_invalid');
   return save(scope,{...old,jobId});
  },
 };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
