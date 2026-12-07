import {isQuestionMode} from '../learning/question-mode';
import {isUploadPurpose,type UploadPreparationSettings} from './upload-purpose';
export type UploadRecovery={assetId:string;documentVersionId:string;jobId:string;preparation?:UploadPreparationSettings};
type RecoveryStorage=Pick<Storage,'getItem'|'setItem'> & Partial<Pick<Storage,'removeItem'|'key'>> & {readonly length?:number};
/** Tab-scoped recovery only. Persisted server settings remain authoritative. */
export function createUploadRecoveryStore(storage:RecoveryStorage){
 const inactive='inactive';
 function key(workspaceId:string){if(!uuid(workspaceId))throw new Error('upload_recovery_invalid');return `sushua.upload-recovery.v1:${workspaceId}`;}
 function activeKey(purpose:'material'|'questions'){return `sushua.upload-active.v1:${purpose}`;}
 function read(workspaceId:string):UploadRecovery|null{
  let raw:string|null;try{raw=storage.getItem(key(workspaceId));}catch{throw new Error('upload_recovery_unavailable');}
  if(raw===null)return null;
  let row;try{row=JSON.parse(raw);}catch{throw new Error('upload_recovery_invalid');}
  if(!row||![1,2].includes(row.schemaVersion)||row.workspaceId!==workspaceId||![row.assetId,row.documentVersionId,row.jobId].every(uuid)||Object.keys(row).some(k=>!['schemaVersion','workspaceId','assetId','documentVersionId','jobId','preparation'].includes(k))||(row.preparation!==undefined&&!validSettings(row.preparation)))throw new Error('upload_recovery_invalid');
  return {assetId:row.assetId,documentVersionId:row.documentVersionId,jobId:row.jobId,...(row.preparation?{preparation:row.preparation}:{})};
 }
 function discoverActive(purpose:'material'|'questions'):{workspaceId:string;recovery:UploadRecovery}|null{
  if(typeof storage.key!=='function'||typeof storage.length!=='number')return null;
  let found:{workspaceId:string;recovery:UploadRecovery}|null=null;
  for(let index=0;index<storage.length;index++){const storageKey=storage.key(index);if(!storageKey?.startsWith('sushua.upload-recovery.v1:'))continue;const workspaceId=storageKey.slice('sushua.upload-recovery.v1:'.length);if(!uuid(workspaceId))continue;try{const recovery=read(workspaceId);if(recovery?.preparation?.documentKind===purpose)found={workspaceId,recovery};}catch{/* one corrupt historical row must not hide a valid active task */}}
  if(found)try{storage.setItem(activeKey(purpose),found.workspaceId);}catch{/* recovery can continue without caching the pointer */}
  return found;
 }
 return {read,readActive(purpose:'material'|'questions'):{workspaceId:string;recovery:UploadRecovery}|null{
  let workspaceId:string|null;try{workspaceId=storage.getItem(activeKey(purpose));}catch{throw new Error('upload_recovery_unavailable');}
  if(workspaceId===null)return discoverActive(purpose);if(workspaceId===inactive)return null;if(!uuid(workspaceId))throw new Error('upload_recovery_invalid');
  const recovery=read(workspaceId);if(!recovery){try{storage.removeItem?.(activeKey(purpose));}catch{/* stale pointer is harmless */}return null;}
  return {workspaceId,recovery};
 },clearActive(workspaceId:string){
  try{for(const purpose of ['material','questions'] as const)if(storage.getItem(activeKey(purpose))===workspaceId)storage.setItem(activeKey(purpose),inactive);}catch{throw new Error('upload_recovery_unavailable');}
 },clear(workspaceId:string){
  try{if(!storage.removeItem)throw new Error();storage.removeItem(key(workspaceId));for(const purpose of ['material','questions'] as const)if(storage.getItem(activeKey(purpose))===workspaceId)storage.setItem(activeKey(purpose),inactive);}catch{throw new Error('upload_recovery_unavailable');}
 },save(workspaceId:string,value:UploadRecovery){
  if(![value.assetId,value.documentVersionId,value.jobId].every(uuid)||(value.preparation!==undefined&&!validSettings(value.preparation)))throw new Error('upload_recovery_invalid');
  const storageKey=key(workspaceId),raw=JSON.stringify({schemaVersion:2,workspaceId,assetId:value.assetId,documentVersionId:value.documentVersionId,jobId:value.jobId,...(value.preparation?{preparation:value.preparation}:{})});
  try{storage.setItem(storageKey,raw);if(storage.getItem(storageKey)!==raw)throw new Error();if(value.preparation)storage.setItem(activeKey(value.preparation.documentKind),workspaceId);}catch{throw new Error('upload_recovery_unavailable');}
 }};
}
function validSettings(value:unknown):value is UploadPreparationSettings{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const s=value as Record<string,unknown>;
 return Object.keys(s).every(k=>['documentKind','difficulty','intent','count','strategy','questionMode','generateQuestions','generateNotes','noteSettings'].includes(k))&&(s.generateQuestions===undefined||typeof s.generateQuestions==='boolean')&&(s.generateNotes===undefined||typeof s.generateNotes==='boolean')&&(s.generateQuestions!==false||s.generateNotes===true)&&(s.noteSettings===undefined||!!s.noteSettings&&typeof s.noteSettings==='object'&&!Array.isArray(s.noteSettings))&&(s.questionMode===undefined||isQuestionMode(s.questionMode))&&isUploadPurpose(s.documentKind)&&(s.difficulty===undefined||[1,3,5].includes(Number(s.difficulty))&&typeof s.difficulty==='number')&&(s.intent===undefined||['round','count','coverage'].includes(String(s.intent)))&&(s.strategy===undefined||['coverage','priority','random'].includes(String(s.strategy)))&&(s.count===undefined?s.intent!=='count':s.intent==='count'&&Number.isInteger(s.count)&&Number(s.count)>=1&&Number(s.count)<=100);
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
