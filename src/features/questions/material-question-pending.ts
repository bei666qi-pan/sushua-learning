import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
export type MaterialQuestionScope={learnerId:string;workspaceId:string;documentVersionId:string};
export type MaterialQuestionPending=MaterialQuestionScope&{schemaVersion:1;count:number;difficulty?:GenerationDifficulty;key:string;jobId?:string};
export function createMaterialQuestionPendingStore(storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>){
 function storageKey(scope:MaterialQuestionScope){
  if(![scope.learnerId,scope.workspaceId,scope.documentVersionId].every(uuid))throw new Error('question_pending_invalid');
  return `sushua.material-questions.v1:${scope.learnerId}:${scope.workspaceId}:${scope.documentVersionId}`;
 }
 function valid(row:{count:number;difficulty?:GenerationDifficulty;key:string}){return (row.difficulty===undefined||isGenerationDifficulty(row.difficulty))&&Number.isInteger(row.count)&&row.count>=1&&row.count<=50&&typeof row.key==='string'&&!!row.key.trim()&&row.key.length<=200;}
 function read(scope:MaterialQuestionScope):MaterialQuestionPending|null{
  let raw:string|null;try{raw=storage.getItem(storageKey(scope));}catch{throw new Error('question_pending_unavailable');}
  if(raw===null)return null;
  let row:MaterialQuestionPending;try{row=JSON.parse(raw);}catch{throw new Error('question_pending_invalid');}
  if(!row||typeof row!=='object'||Array.isArray(row)||row.schemaVersion!==1||row.learnerId!==scope.learnerId||row.workspaceId!==scope.workspaceId||row.documentVersionId!==scope.documentVersionId
   ||!valid(row)||(row.jobId!==undefined&&!uuid(row.jobId))||Object.keys(row).some(key=>!['schemaVersion','learnerId','workspaceId','documentVersionId','count','difficulty','key','jobId'].includes(key)))throw new Error('question_pending_invalid');
  return row;
 }
 function save(scope:MaterialQuestionScope,row:MaterialQuestionPending){
  const key=storageKey(scope),raw=JSON.stringify(row);
  try{storage.setItem(key,raw);if(storage.getItem(key)!==raw)throw new Error();}catch{throw new Error('question_pending_unavailable');}
  return row;
 }
 return {read,
  prepare(scope:MaterialQuestionScope,input:{count:number;difficulty?:GenerationDifficulty;key:string}){
   if(!valid(input))throw new Error('question_pending_invalid');
   const old=read(scope);if(old){if(old.count!==input.count||old.difficulty!==input.difficulty)throw new Error('question_pending_conflict');return old;}
   return save(scope,{schemaVersion:1,...scope,count:input.count,...(input.difficulty===undefined?{}:{difficulty:input.difficulty}),key:input.key});
  },
  accept(scope:MaterialQuestionScope,key:string,jobId:string){
   const old=read(scope);if(!old||old.key!==key||(old.jobId&&old.jobId!==jobId))throw new Error('question_pending_conflict');
   if(!uuid(jobId))throw new Error('question_pending_invalid');
   return save(scope,{...old,jobId});
  },
  clear(scope:MaterialQuestionScope,jobId:string){
   const old=read(scope);if(!old||old.jobId!==jobId)throw new Error('question_pending_conflict');
   const key=storageKey(scope);try{storage.removeItem(key);if(storage.getItem(key)!==null)throw new Error();}catch{throw new Error('question_pending_unavailable');}
  },
 };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
