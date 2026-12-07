import type {UploadPreparationSettings} from './upload-purpose';
import type {UploadRecovery} from './recovery';
export type ImportMethod='file'|'text'|'link';
export type ImportItem={id:string;name:string;signature:string;key:string;status:'queued'|'uploading'|'needs-file'|'uploaded'|'submitted'|'failed';settings:UploadPreparationSettings;upload?:UploadRecovery;documentVersionId?:string;error?:string;deferPreparation?:boolean;enhancedRecognition?:boolean;capacityWaiting?:boolean};
export type ImportSession={id:string;workspace:string;items:ImportItem[]};
type StorageAccess=Pick<Storage,'getItem'|'setItem'>;
/** Generated text files share a timestamp; their content must distinguish edited drafts. */
export async function textImportSignature(file:File){
 const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
 return `${file.name}:${file.size}:text:${Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')}`;
}
export function safeImportReturn(value?:string){return value?.startsWith('/')&&!value.startsWith('//')&&!/[\\\r\n\t]/.test(value)?value:'/home';}
export function importHref({workspace,title,returnTo,method='link'}:{workspace?:string;title?:string;returnTo?:string;method?:ImportMethod}={}){
 const query=new URLSearchParams({action:'add',method});if(workspace)query.set('workspace',workspace);if(title)query.set('title',title);if(returnTo)query.set('returnTo',safeImportReturn(returnTo));return `/upload?${query}`;
}
export function saveImportSession(storage:StorageAccess,session:ImportSession){storage.setItem(`sushua.import.v1:${session.id}`,JSON.stringify(session));}
export function loadImportSession(storage:StorageAccess,id:string):ImportSession|null{
 const raw=storage.getItem(`sushua.import.v1:${id}`);if(!raw)return null;
 const value=JSON.parse(raw) as ImportSession;
 if(value.id!==id||typeof value.workspace!=='string'||!Array.isArray(value.items)||value.items.some(i=>!i.id||!i.key||!['material','questions'].includes(i.settings?.documentKind)))throw Error('导入记录无法恢复，请从课程资料查看已保存的内容。');
 return {...value,items:value.items.map(i=>({...i,capacityWaiting:false,status:!i.upload&&['queued','uploading'].includes(i.status)?'needs-file':i.status}))};
}
/** A lost create response is not proof of failure: only a read can confirm the task exists. */
export async function confirmImportedPreparation<T extends {documentVersionId:string}>(documentVersionId:string,create:()=>Promise<T>,read:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
 try{return await create();}catch(error){
  signal?.throwIfAborted();
  if(!(error instanceof Error)||!['TimeoutError','TypeError','NetworkError'].includes(error.name))throw error;
  let saved:T;
  try{saved=await read();}catch{signal?.throwIfAborted();throw error;}
  signal?.throwIfAborted();
  if(saved.documentVersionId!==documentVersionId)throw error;
  return saved;
 }
}
/** Save the upload receipt before starting preparation, so retries never upload it twice. */
export async function runImportItem(item:ImportItem,transport:{upload:()=>Promise<UploadRecovery>;prepare:(body:UploadPreparationSettings&{documentVersionId:string})=>Promise<unknown>},save:(item:ImportItem)=>void){
 let next={...item};if(!next.upload){next={...next,status:'uploading',error:undefined};save(next);const upload=await transport.upload();next={...next,upload:{...upload,preparation:next.settings},status:'uploaded'};save(next);}
 if(!next.deferPreparation)await transport.prepare({documentVersionId:next.upload!.documentVersionId,...next.settings});next={...next,status:'submitted',error:undefined};save(next);return next;
}
