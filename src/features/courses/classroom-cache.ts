'use client';
import type {ClassroomDraft} from './classroom-model';
export type CachedRecordingPart={key:string;ownerId:string;recordingId:string;sequence:number;blob:Blob;sha256:string;size:number;uploaded:boolean};
export type ClassroomAttachment={id:string;ownerId:string;recordingId:string;name:string;blob:Blob;documentVersionId?:string;assetId?:string;jobId?:string};
const NAME='sushua-classroom-recordings-v1';
async function database(){return new Promise<IDBDatabase>((resolve,reject)=>{
 const r=indexedDB.open(NAME,1);r.onupgradeneeded=()=>{r.result.createObjectStore('drafts',{keyPath:'id'});r.result.createObjectStore('chunks',{keyPath:'key'});r.result.createObjectStore('photos',{keyPath:'id'});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
});}
async function run<T>(name:string,write:boolean,fn:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
 const db=await database();try{return await new Promise<T>((resolve,reject)=>{const tx=db.transaction(name,write?'readwrite':'readonly');const r=fn(tx.objectStore(name));tx.oncomplete=()=>resolve(r.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('local_recording_unavailable'));});}finally{db.close();}
}
export const classroomCache={
 save:(draft:ClassroomDraft)=>run('drafts',true,s=>s.put(draft)),
 async linkWorkspace(id:string,ownerId:string,workspaceId:string){
  const db=await database();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction('drafts','readwrite'),store=tx.objectStore('drafts'),request=store.get(id);request.onsuccess=()=>{const current=request.result as ClassroomDraft|undefined;if(current?.ownerId===ownerId)store.put({...current,workspaceId});};tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}finally{db.close();}
 },
 async list(ownerId:string){return (await run<ClassroomDraft[]>('drafts',false,s=>s.getAll())).filter(d=>d.ownerId===ownerId).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));},
 async parts(id:string,ownerId:string){const prefix=`${ownerId}:${id}:`;return (await run<CachedRecordingPart[]>('chunks',false,s=>s.getAll(IDBKeyRange.bound(prefix,prefix+'\uffff')))).filter(c=>c.recordingId===id&&c.ownerId===ownerId).sort((a,b)=>a.sequence-b.sequence);},
 async putPart(draft:ClassroomDraft,sequence:number,blob:Blob){
  const hash=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  const part:CachedRecordingPart={key:`${draft.ownerId}:${draft.id}:${sequence}`,ownerId:draft.ownerId,recordingId:draft.id,sequence,blob,size:blob.size,sha256:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join(''),uploaded:false};
  const db=await database();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(['drafts','chunks'],'readwrite');tx.objectStore('chunks').put(part);const drafts=tx.objectStore('drafts'),latest=drafts.get(draft.id);latest.onsuccess=()=>{const current=latest.result as ClassroomDraft|undefined;drafts.put(current?{...draft,...current,durationMs:Math.max(draft.durationMs,current.durationMs),stopped:current.stopped||draft.stopped}:draft);};tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}finally{db.close();}return part;
 },
 uploaded:(part:CachedRecordingPart)=>run('chunks',true,s=>s.put({...part,uploaded:true})),
 attachment:(photo:ClassroomAttachment)=>run('photos',true,s=>s.put(photo)),
 async attachments(id:string,ownerId:string){return (await run<ClassroomAttachment[]>('photos',false,s=>s.getAll())).filter(p=>p.recordingId===id&&p.ownerId===ownerId);},
 async removeAttachment(id:string,ownerId:string){const row=await run<ClassroomAttachment|undefined>('photos',false,s=>s.get(id));if(row?.ownerId===ownerId)await run('photos',true,s=>s.delete(id));},
 async claim(draft:ClassroomDraft,ownerId:string){
  if(!draft.ownerId.startsWith('device:'))throw Error('学习身份已变化，请回到原账号同步。');
  const parts=await this.parts(draft.id,draft.ownerId),photos=await this.attachments(draft.id,draft.ownerId),db=await database();
  const next={...draft,ownerId};try{await new Promise<void>((resolve,reject)=>{
   const tx=db.transaction(['drafts','chunks','photos'],'readwrite');tx.objectStore('drafts').put(next);
   for(const part of parts){tx.objectStore('chunks').delete(part.key);tx.objectStore('chunks').put({...part,ownerId,key:`${ownerId}:${draft.id}:${part.sequence}`});}
   for(const photo of photos)tx.objectStore('photos').put({...photo,ownerId});tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);
  });}finally{db.close();}return next;
 },
 async remove(id:string,ownerId:string){for(const p of await this.parts(id,ownerId))await run('chunks',true,s=>s.delete(p.key));for(const p of await this.attachments(id,ownerId))await run('photos',true,s=>s.delete(p.id));await run('drafts',true,s=>s.delete(id));},
};
