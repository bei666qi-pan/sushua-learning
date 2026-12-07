import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import {sessionIdValid} from './progressive-api';
import {readCourseBody} from './request-body';
import {createDocumentOrganizationStore} from './document-organization-store';
export async function documentOrganizationRoute(request:Request,runtime:PostgresRuntime,actor:CourseActor,resource:string){
 const parts=resource.split('/'),version=parts[1],chapter=parts[2];
 if(parts.length!==3||!sessionIdValid(version)||!sessionIdValid(chapter))throw Error('invalid_request');
 const store=createDocumentOrganizationStore(runtime);
 if(request.method==='GET')return store.read(actor,version,chapter);
 if(request.method!=='POST')throw Error('invalid_request');
 const body=JSON.parse((await readCourseBody(request,4096)).toString('utf8')),key=request.headers.get('idempotency-key');
 if(!body||Array.isArray(body)||Object.keys(body).join(',')!=='action'||body.action!=='create'||!key||key.length>200)throw Error('invalid_request');
 return store.create(actor,version,chapter,key);
}
