'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {CLIENT_EVENT_CODES,parseClientOperationalEvent} from './events';
import type {RuntimeDiagnostic} from './runtime-diagnostic';
const key='sushua:operational-event-outbox';let sending=false;let listening=false;
function read(){try{const data=JSON.parse(localStorage.getItem(key)??'[]');return Array.isArray(data)?data.flatMap(e=>{try{return [parseClientOperationalEvent(e)];}catch{return [];}}).slice(-50):[];}catch{return [];}}
function enqueue(event:unknown){
 try{localStorage.setItem(key,JSON.stringify([...read(),parseClientOperationalEvent(event)].slice(-50)));}catch{return;}
 if(!listening){listening=true;window.addEventListener('online',()=>void flushOperationalEvents());}
 void flushOperationalEvents();
}
export function reportAiFallback(code:string|undefined,state='shown',queued=false){
 const safeCode=queued?'ai_queued':CLIENT_EVENT_CODES.includes(code as typeof CLIENT_EVENT_CODES[number])?code!:'unavailable';
 try{enqueue({id:crypto.randomUUID(),code:safeCode,surface:'ai_feedback',state});}catch{/* Observation never replaces the user's action. */}
}
export async function reportRuntimeError(diagnostic:RuntimeDiagnostic,until:number){
 try{
  if(Date.now()>=until||!navigator.onLine)throw Error('diagnostic_unavailable');
  const event=parseClientOperationalEvent({id:crypto.randomUUID(),code:'client_runtime_error',surface:'browser',state:'runtime_error',diagnostic});
  const response=await fetch('/api/operations/events',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(event),signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error('diagnostic_unavailable');
 }catch{reportAiFallback('client_runtime_error','runtime_error');}
}
export async function flushOperationalEvents(){
 if(sending||!navigator.onLine)return;sending=true;
 try{for(const event of read()){const response=await fetch('/api/operations/events',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(event),signal:AbortSignal.timeout(5000)});if(!response.ok)break;localStorage.setItem(key,JSON.stringify(read().filter(e=>e.id!==event.id)));}}catch{/* Keep pending events; reporting never replaces the learning error. */}finally{sending=false;}
}

export function reportCourseLearning(code:'study_task_started'|'study_task_completed'|'audio_requested'|'audio_playback_failed'|'audio_generation_failed'|'matching_completed',state:'started'|'completed'|'failed',id=crypto.randomUUID()){
 try{const event=parseClientOperationalEvent({id,code,surface:'course_learning',state});localStorage.setItem(key,JSON.stringify([...read().filter(e=>e.id!==id),event].slice(-50)));}catch{return;}void flushOperationalEvents();
}
