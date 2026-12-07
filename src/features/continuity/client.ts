'use client';
import {learningFetch} from '@/features/auth/learning-session';
import {targetKey,type ContinuityEntry,type LearningTarget,type LearningCursor,type LearningPreferences} from './model';
export type ContinuitySnapshot={learnerId:string;entries:ContinuityEntry[];preferences:{value:LearningPreferences;revision:number}};
type Local=ContinuityEntry&{pending?:{revision:number;defer?:boolean}};
const cache=new Map<string,Promise<ContinuitySnapshot>>(),writes=new Map<string,Promise<unknown>>();
const storageKey=(actor:string,target:LearningTarget)=>`sushua:continuity:${actor}:${target.workspaceId}:${targetKey(target)}`;
function local(actor:string,target:LearningTarget):Local|undefined{try{return JSON.parse(localStorage.getItem(storageKey(actor,target))??'null')??undefined;}catch{return undefined;}}
function store(actor:string,entry:Local){try{localStorage.setItem(storageKey(actor,entry.target),JSON.stringify(entry));}catch{throw Error('cursor_storage_unavailable');}}
async function request<T>(actor:string,body?:unknown,key?:string):Promise<T>{const r=await learningFetch('/api/v1/learning-continuity'+(key?'?key='+encodeURIComponent(key):''),{credentials:'same-origin',cache:'no-store',headers:{'x-expected-learner-id':actor,...(body?{'content-type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000)});const b=await r.json();if(!r.ok)throw Error(b.error?.code??'unavailable');return b.data;}
export function readLearningContinuity(actor:string,fresh=false){if(fresh)cache.delete(actor);let value=cache.get(actor);if(!value){value=request<ContinuitySnapshot>(actor).catch(e=>{cache.delete(actor);throw e;});cache.set(actor,value);}return value;}
export async function readCheckpoint(actor:string,target:LearningTarget){
 const saved=local(actor,target);let remote:ContinuityEntry|undefined;
 try{remote=(await request<ContinuitySnapshot>(actor,undefined,targetKey(target))).entries[0];}catch{return saved;}
 if(saved?.pending){if((remote?.revision??0)===saved.pending.revision){void flushCheckpoint(actor,target).catch(()=>{});return saved;}if(remote?.mutationId!==saved.mutationId&&remote)store(actor,remote);return remote??saved;}
 if(remote)store(actor,remote);return remote??saved;
}
export function stageCheckpoint(actor:string,target:LearningTarget,cursor:LearningCursor,status:'active'|'complete'='active',defer=false){
 const prior=local(actor,target),entry:Local={key:targetKey(target),target,cursor:{...prior?.cursor,...cursor,...(!defer?{started:true}:{})},status,revision:prior?.revision??0,deferredUntil:defer?new Date(Date.now()+86400000).toISOString():null,updatedAt:new Date().toISOString(),mutationId:crypto.randomUUID(),pending:{revision:prior?.pending?.revision??prior?.revision??0,...(defer?{defer:true}:{})}};
 store(actor,entry);return entry;
}
export function flushCheckpoint(actor:string,target:LearningTarget):Promise<void>{
 const id=storageKey(actor,target),chain=writes.get(id)??Promise.resolve();
 const next=chain.catch(()=>{}).then(async()=>{const entry=local(actor,target);if(!entry?.pending)return;
  const result=await request<{entry?:ContinuityEntry;conflict?:boolean}>(actor,{target:entry.target,cursor:entry.cursor,status:entry.status,defer:entry.pending.defer===true,revision:entry.pending.revision,mutationId:entry.mutationId});
  const current=local(actor,target);if(result.entry){if(current?.mutationId===entry.mutationId||result.conflict)store(actor,result.entry);else if(current?.pending){store(actor,{...current,revision:result.entry.revision,pending:{...current.pending,revision:result.entry.revision}});}}cache.delete(actor);
 });writes.set(id,next);void next.finally(()=>{if(writes.get(id)===next)writes.delete(id);}).catch(()=>{});return next;
}
export async function saveCheckpoint(actor:string,target:LearningTarget,cursor:LearningCursor,status:'active'|'complete'='active',defer=false){if(defer){const remote=(await request<ContinuitySnapshot>(actor,undefined,targetKey(target))).entries[0];if(remote)store(actor,remote);}else if(!local(actor,target))await readCheckpoint(actor,target);stageCheckpoint(actor,target,cursor,status,defer);await flushCheckpoint(actor,target);window.dispatchEvent(new Event('sushua:continuity-changed'));}
export function saveLearningPreferences(actor:string,value:LearningPreferences):Promise<void>{
 const id='preferences:'+actor,chain=writes.get(id)??Promise.resolve();
 const next=chain.catch(()=>{}).then(async()=>{const state=await readLearningContinuity(actor,true);const result=await request<{value:LearningPreferences;revision:number}>(actor,{preferences:value,revision:state.preferences.revision});state.preferences=result;cache.delete(actor);});
 writes.set(id,next);void next.finally(()=>{if(writes.get(id)===next)writes.delete(id);}).catch(()=>{});return next;
}
