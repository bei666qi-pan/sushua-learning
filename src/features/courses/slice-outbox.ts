'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
type PendingSlice={key:string;courseId:string;sessionId:string;sequence:number;startMs:number;endMs:number;wav:Uint8Array};
const inFlight=new Map<string,Promise<void>>();
async function open(){return new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('sushua-course-slices-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('slices',{keyPath:'key'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function transact<T>(write:boolean,fn:(s:IDBObjectStore)=>IDBRequest<T>){const db=await open();try{return await new Promise<T>((resolve,reject)=>{const tx=db.transaction('slices',write?'readwrite':'readonly');const r=fn(tx.objectStore('slices'));tx.oncomplete=()=>resolve(r.result);tx.onerror=()=>reject(tx.error);});}finally{db.close();}}
export async function queueProgressiveSlice(courseId:string,sessionId:string,wav:Uint8Array,sequence:number,startMs:number,endMs:number){
 const key=`${courseId}:${sessionId}:${sequence}`,slice={key,courseId,sessionId,wav,sequence,startMs,endMs};
 await transact(true,s=>s.put(slice satisfies PendingSlice));
 const pending=await transact<PendingSlice[]>(false,s=>s.getAll()).catch(()=>[]);
 const previous=pending.filter(s=>s.courseId===courseId&&s.sessionId===sessionId&&s.sequence<sequence).sort((a,b)=>a.sequence-b.sequence)[0];
 if(previous)void deliver(previous).catch(()=>{/* Keep the old slice for a later retry. */});
 return {delivered:deliver(slice)};
}
/** Existing callers can still wait for the durable server receipt. */
export async function sendProgressiveSlice(courseId:string,sessionId:string,wav:Uint8Array,sequence:number,startMs:number,endMs:number){
 const {delivered}=await queueProgressiveSlice(courseId,sessionId,wav,sequence,startMs,endMs);
 await delivered;
}
function deliver(slice:PendingSlice){
 const existing=inFlight.get(slice.key);if(existing)return existing;
 const task=deliverOnce(slice).finally(()=>{if(inFlight.get(slice.key)===task)inFlight.delete(slice.key);});
 inFlight.set(slice.key,task);return task;
}
async function deliverOnce(slice:PendingSlice){const response=await fetch(`/api/v1/workspaces/${slice.courseId}/course/live-transcript?session=${slice.sessionId}`,{method:'POST',credentials:'same-origin',headers:{'content-type':'audio/wav','x-recording-sequence':String(slice.sequence),'x-recording-start-ms':String(slice.startMs),'x-recording-end-ms':String(slice.endMs)},body:new Blob([Uint8Array.from(slice.wav)],{type:'audio/wav'}),signal:AbortSignal.timeout(25000)});if(!response.ok){const value=await response.json().catch(()=>({}));throw Object.assign(Error(value.error?.message??'这段声音尚未同步，已保存在本机。'),{code:value.error?.code});}await transact(true,s=>s.delete(slice.key));}
export async function flushProgressiveSlices(courseId:string,sessionId:string){const all=await transact<PendingSlice[]>(false,s=>s.getAll());for(const slice of all.filter(s=>s.courseId===courseId&&s.sessionId===sessionId).sort((a,b)=>a.sequence-b.sequence))await deliver(slice);}
export async function nextProgressiveSequence(courseId:string,sessionId:string){const all=await transact<PendingSlice[]>(false,s=>s.getAll());return Math.max(0,...all.filter(s=>s.courseId===courseId&&s.sessionId===sessionId).map(s=>s.sequence+1));}
