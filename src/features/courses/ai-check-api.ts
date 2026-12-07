import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import {readCourseBody} from './request-body';
import {createAICheckStore,type CheckTarget} from './ai-check-store';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
function target(value:Record<string,unknown>):CheckTarget{
 if(!['note','question','flashcard'].includes(String(value.kind))||!uuid(value.id)||typeof value.version!=='string'||(value.kind==='note'?!/^[1-9][0-9]{0,8}$/.test(value.version):!uuid(value.version)))throw Error('invalid_request');
 return {kind:value.kind as CheckTarget['kind'],id:value.id,version:value.version};
}
export async function aiCheckRoute(request:Request,runtime:PostgresRuntime,actor:CourseActor){
 const store=createAICheckStore(runtime);
 if(request.method==='GET'){
  const q=new URL(request.url).searchParams;
  if(q.get('action')==='quote'){
   const value=await store.quote(actor,target(Object.fromEntries(q)));
   return {version:value.version,points:value.points,evidenceIncomplete:value.snapshot.evidenceIncomplete};
  }
  const id=q.get('id');if(!uuid(id))throw Error('invalid_request');return store.read(actor,id);
 }
 if(request.method!=='POST')throw Error('invalid_request');
 const body=JSON.parse((await readCourseBody(request,16000)).toString('utf8'));
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('invalid_request');
 if(body.action==='apply'){
  if(Object.keys(body).sort().join(',')!=='action,id,selected'||!uuid(body.id)||!Array.isArray(body.selected)||!body.selected.length||body.selected.length>500||body.selected.some((id:unknown)=>typeof id!=='string'||id.length>200))throw Error('invalid_request');
  return store.apply(actor,body.id,body.selected);
 }
 if(body.action!=='create'||Object.keys(body).sort().join(',')!=='action,points,target,version'||!body.target||!Number.isSafeInteger(body.version)||body.version<0||!Number.isSafeInteger(body.points)||body.points<0)throw Error('invalid_request');
 const key=request.headers.get('idempotency-key');if(!uuid(key))throw Error('invalid_request');
 return store.create(actor,target(body.target),key,{version:body.version,points:body.points});
}
