import {randomUUID} from 'node:crypto';
import {capacityPrefix,capacityRedis} from '../capacity/server';
import type {CourseActor} from './store';
import type {TranscriptSlice} from './progressive-model';

type Redis=Pick<Awaited<ReturnType<typeof capacityRedis>>,'eval'|'hGetAll'|'hDel'>;
type Ports={redis:()=>Promise<Redis>;now:()=>number};
const ports:Ports={redis:capacityRedis,now:Date.now};
const key=(actor:CourseActor,id:string)=>`${capacityPrefix()}:transcript-preview:${actor.workspaceId}:${actor.learnerId}:${id}`;
const ttlSeconds=30;

/** Display-only, short-lived text. Never put provisional words into evidence or paid checkpoints. */
export async function withTranscriptPreview<T>(actor:CourseActor,id:string,work:(publish:(slice:TranscriptSlice)=>Promise<void>)=>Promise<T>,deps:Ports=ports):Promise<T>{
 const token=randomUUID(),cacheKey=key(actor,id);let last=-Infinity,disabled=false,written=false;
 try{return await work(async slice=>{
  const now=deps.now();if(disabled||now-last<500||!slice.text||slice.text.length>64000)return;last=now;
  try{const redis=await deps.redis();await redis.eval("redis.call('HSET',KEYS[1],ARGV[1],ARGV[2]);redis.call('EXPIRE',KEYS[1],ARGV[3]);return 1",{keys:[cacheKey],arguments:[token,JSON.stringify({...slice,updatedAt:now}),String(ttlSeconds)]});written=true;}
  catch{disabled=true;/* Preview failure must not cancel or replay a paid recognition. */}
 });}finally{if(written)try{await (await deps.redis()).hDel(cacheKey,token);}catch{/* The short TTL removes abandoned previews. */}}
}

/** Caller must first authorize the session and only use this for UI projection. */
export async function readTranscriptPreviews(actor:CourseActor,id:string,deps:Ports=ports):Promise<TranscriptSlice[]>{
 try{
  const entries=await (await deps.redis()).hGetAll(key(actor,id)),now=deps.now();
  return Object.values(entries).flatMap(raw=>{
   try{const value=JSON.parse(raw);return typeof value.text==='string'&&value.text.length<=64000&&Number.isSafeInteger(value.sequence)&&value.sequence>=0&&Number.isSafeInteger(value.startMs)&&Number.isSafeInteger(value.endMs)&&value.startMs>=0&&value.endMs>value.startMs&&Number.isFinite(value.updatedAt)&&now-value.updatedAt>=0&&now-value.updatedAt<ttlSeconds*1000?[{sequence:value.sequence,startMs:value.startMs,endMs:value.endMs,text:value.text}]:[];}catch{return [];}
  }).sort((a,b)=>a.sequence-b.sequence).slice(0,4);
 }catch{return [];}
}
