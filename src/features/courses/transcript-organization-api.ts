import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import {sessionIdValid} from './progressive-api';
import {readCourseBody} from './request-body';
import {createTranscriptOrganizationStore} from './transcript-organization-store';
export async function transcriptOrganizationRoute(request:Request,runtime:PostgresRuntime,actor:CourseActor,sessionId:string){
 const store=createTranscriptOrganizationStore(runtime);
 if(request.method==='GET')return store.read(actor,sessionId);
 if(request.method!=='POST')throw Error('invalid_request');
 const body=JSON.parse((await readCourseBody(request,100000)).toString('utf8'));
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('invalid_request');
 if(body.action==='create'){
  const key=request.headers.get('idempotency-key');
  if(Object.keys(body).sort().join(',')==='action,range'){
   const range=body.range;
   if(!key||key.length>200||!range||Object.keys(range).sort().join(',')!=='endMs,startMs'||!Number.isSafeInteger(range.startMs)||!Number.isSafeInteger(range.endMs)||range.startMs<0||range.endMs<=range.startMs||range.endMs>14400000)throw Error('invalid_request');
   return store.create(actor,sessionId,[],key,range);
  }
  if(Object.keys(body).sort().join(',')!=='action,sectionIds'||!key||key.length>200||!Array.isArray(body.sectionIds)||!body.sectionIds.length||body.sectionIds.length>1000||body.sectionIds.some((id:unknown)=>!sessionIdValid(id)))throw Error('invalid_request');
  return store.create(actor,sessionId,body.sectionIds,key);
 }
 if(body.action==='reconcile'&&Object.keys(body).join(',')==='action')return store.reconcile(actor,sessionId);
 if(!['apply','discard'].includes(body.action)||!sessionIdValid(body.id)||Object.keys(body).sort().join(',')!=='action,id')throw Error('invalid_request');
 return store.decide(actor,sessionId,body.id,body.action);
}
