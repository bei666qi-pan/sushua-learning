import {emptyDocument,type AnnotationDocument,type AnnotationOperation,type AnnotationScope} from './model';
import type {AnnotationPersistence} from './session';
type RecordValue={key:string;document?:AnnotationDocument;operation?:AnnotationOperation;at?:number;order?:number};
let database:Promise<IDBDatabase>|undefined;
function open(){return database??=new Promise<IDBDatabase>((resolve,reject)=>{const request=indexedDB.open('sushua-annotations',1);request.onupgradeneeded=()=>{request.result.createObjectStore('records',{keyPath:'key'});};request.onsuccess=()=>resolve(request.result);request.onerror=()=>{database=undefined;reject(request.error);};});}
async function transaction<T>(mode:IDBTransactionMode,action:(store:IDBObjectStore,set:(v:T)=>void)=>void):Promise<T>{
 const db=await open();return new Promise((resolve,reject)=>{const tx=db.transaction('records',mode);let value:T;action(tx.objectStore('records'),v=>{value=v;});tx.oncomplete=()=>resolve(value);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('annotation_storage_failed'));});
}
export const annotationPersistence:AnnotationPersistence={
 async load(key){return transaction('readonly',(store,set)=>{const req=store.getAll(IDBKeyRange.bound(key+':',key+':\uffff'));req.onsuccess=()=>{const rows=req.result as RecordValue[];set({document:rows.find(r=>r.document)?.document??emptyDocument(),pending:rows.filter(r=>r.operation).sort((a,b)=>(a.order??0)-(b.order??0)||(a.at??0)-(b.at??0)||a.key.localeCompare(b.key)).map(r=>r.operation!)});};});},
 cache(key,document){return transaction('readwrite',(store,set)=>{store.put({key:key+':document',document});set(undefined);});},
 append(key,operation){return transaction('readwrite',(store,set)=>{const recordKey=key+':op:'+operation.id;const existing=store.get(recordKey);existing.onsuccess=()=>{if(existing.result){set(undefined);return;}const counter=store.get('__sequence');counter.onsuccess=()=>{const order=(counter.result?.order??0)+1;store.put({key:'__sequence',order});store.put({key:recordKey,operation,at:Date.now(),order});set(undefined);};};});},
 ack(key,ids){return transaction('readwrite',(store,set)=>{ids.forEach(id=>store.delete(key+':op:'+id));set(undefined);});},
};
// After a server-confirmed claim, move only the explicitly claimed question queue.
export async function moveAnnotationQueue(fromKey:string,toKey:string){
 return transaction<void>('readwrite',(store,set)=>{const request=store.getAll(IDBKeyRange.bound(fromKey+':op:',fromKey+':op:\uffff'));request.onsuccess=()=>{for(const row of request.result as RecordValue[]){store.put({...row,key:toKey+':op:'+row.operation!.id});store.delete(row.key);}set(undefined);};});
}
export async function pendingAnnotationScopes(learnerId:string):Promise<AnnotationScope[]>{
 return transaction('readonly',(store,set)=>{const request=store.getAllKeys(IDBKeyRange.bound(learnerId+':',learnerId+':\uffff'));request.onsuccess=()=>{
  const scopes=new Map<string,AnnotationScope>();for(const recordKey of request.result){const value=String(recordKey),operation=value.lastIndexOf(':op:');if(operation<0)continue;const key=value.slice(learnerId.length+1,operation);const notebook=/^notebook:([^:]+):([^:]+):([^:]+)$/.exec(key);if(notebook){scopes.set(key,{kind:'notebook',workspaceId:notebook[1],notebookId:notebook[2],cardId:notebook[3]});continue;}const workspace=/^workspace:([^:]+):([^:]+)$/.exec(key),bank=/^bank:(.*):(\d+):([a-f0-9]{64})$/.exec(key);if(workspace)scopes.set(key,{kind:'workspace',workspaceId:workspace[1],versionId:workspace[2]});else if(bank)scopes.set(key,{kind:'bank',bankSlug:bank[1],questionId:Number(bank[2]),contentHash:bank[3]});}set([...scopes.values()]);
 };});
}
