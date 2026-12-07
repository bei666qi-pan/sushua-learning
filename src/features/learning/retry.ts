import type {UploadPreparationSettings} from '../uploads/upload-purpose';
import {reparseWorkspaceFile} from '../uploads/client';
import type {UploadRecovery} from '../uploads/recovery';
import {preparationRequest} from './client';
export function needsParseRetry(value:{readable:boolean;errorCode?:string|null;failureStage?:string}|undefined,observedFailure=false):boolean{
 if(value?.readable)return false;
 return observedFailure||value?.errorCode==='document_unreadable'||value?.failureStage==='parse'||value?.failureStage==='scan';
}
export async function retryPreparation(input:{workspaceId:string;documentVersionId:string;parseFailed:boolean;upload?:UploadRecovery;assetId?:string;preparation?:UploadPreparationSettings},dependencies={reparse:reparseWorkspaceFile,prepare:preparationRequest}):Promise<UploadRecovery|undefined>{
 if(input.parseFailed){
  const assetId=input.upload?.assetId??input.assetId;if(!assetId)throw Error('未能找到原文件，请从“我的资料”重新打开。');
  const next=await dependencies.reparse({assetId,key:crypto.randomUUID()});
  await dependencies.prepare(input.workspaceId,undefined,{documentVersionId:next.documentVersionId,...(next.documentVersionId===input.documentVersionId?{retry:true as const}:input.preparation??input.upload?.preparation??{})});
  const preparation=input.preparation??input.upload?.preparation;
  return {...next,...(preparation?{preparation}:{})};
 }
 await dependencies.prepare(input.workspaceId,undefined,{documentVersionId:input.documentVersionId,retry:true});
 return input.upload;
}
