import {energyErrorResponse} from '@/features/energy/server';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createClassroomStore,uuid} from './classroom-store';
import {readCourseBody} from './request-body';
import {recordingPlayback} from './recording-playback';
import {classroomMaterialsStore} from './classroom-materials-store';

export async function classroomRoute(request:Request,parts:string[]=[]){
 let cookie:string|undefined;
 const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store',vary:'Cookie',...(cookie?{'set-cookie':cookie}:{})}});
 try{
  if(!isFeatureEnabled('course_space_v2')||!isFeatureEnabled('course_progressive_learning'))return json({error:{message:'课堂尚未启用。'}},404);
  if(!['GET','POST'].includes(request.method))return json({error:{message:'不支持此操作。'}},405);
  if(request.method==='POST'&&(request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin||request.headers.get('sec-fetch-site')==='cross-site'))return json({error:{message:'请从速刷页面操作。'}},403);
  const identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  if(request.method==='POST'&&request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
  const store=createClassroomStore(getPostgresServerRuntime()),id=parts[0];if(id&&!uuid(id)||parts.length>2)throw Error('invalid_request');
  if(request.method==='GET'){
   if(id&&parts[1]==='materials')return json({data:await classroomMaterialsStore(getPostgresServerRuntime()).list(identity.learnerId,id)});
   if(id&&parts[1]==='recording'){const response=await recordingPlayback(request,getPostgresServerRuntime(),identity.learnerId,id);if(cookie)response.headers.set('set-cookie',cookie);return response;}
   if(parts.length>1)throw Error('invalid_request');
   const course=new URL(request.url).searchParams.get('course');if(course&&course!=='unassigned'&&!uuid(course))throw Error('invalid_request');
   if(id)return json({data:await store.read(identity.learnerId,id)});
   const cursor=new URL(request.url).searchParams.get('cursor');if(cursor&&!uuid(cursor))throw Error('invalid_request');
   const keyword=(new URL(request.url).searchParams.get('q')??'').trim();if(keyword.length>200)throw Error('invalid_request');
   const items=await store.list(identity.learnerId,course==='unassigned'?null:course??undefined,cursor??undefined,keyword);
   return json({data:{learnerId:identity.learnerId,items,...(items.length===100?{nextCursor:items.at(-1)!.id}:{})}});
  }
  const body=JSON.parse((await readCourseBody(request,700000)).toString('utf8'));
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('invalid_request');
  if(!id){if(!uuid(body.id)||!uuid(body.notebookId)||body.title!==undefined&&(typeof body.title!=='string'||body.title.length>100)||body.courseId!==undefined&&body.courseId!==null&&!uuid(body.courseId))throw Error('invalid_request');return json({data:await store.create(identity.learnerId,body)});}
  if(parts[1]==='assignment'){if(body.courseId!==null&&!uuid(body.courseId))throw Error('invalid_request');return json({data:await store.assign(identity.learnerId,id,body.courseId)});}
  if(parts[1]==='organize')return json({data:await store.organize(identity.learnerId,id)});
  if(parts[1]==='recover')return json({data:await store.recover(identity.learnerId,id)});
  if(parts[1]==='finish')return json({data:await store.finish(identity.learnerId,id,body)});
  if(parts[1]==='materials')return json({data:await classroomMaterialsStore(getPostgresServerRuntime()).change(identity.learnerId,id,body)});
  throw Error('invalid_request');
 }catch(error){const energy=energyErrorResponse(error);if(energy)return energy;const code=error instanceof Error?error.message:'';const messages:Record<string,string>={asr_outcome_unknown:'转写结果尚待核对，录音和已有内容已保留。',recording_not_ready:'录音尚未准备好，请稍后重试。',recording_active:'课堂仍在同步，请稍后再整理已保存内容。',not_found:'课堂或课程不存在，或你没有访问权限。',material_limit:'每节最多关联 9 份课件和照片。',invalid_request:'请检查课堂信息后重试。',learner_changed:'账号已变化，请回到原账号同步录音。',source_stale:'课堂原话已变化，请重新打开笔记。',recording_incomplete:'录音尚未全部同步，已保存的本地片段仍保留。',recording_native_unavailable:'录音暂时无法回听，原文件仍然保留。',recording_duration_mismatch:'录音暂时无法回听，原文件仍然保留。',idempotency_conflict:'这节课堂已保存，请重新读取。',ai_consent_required:'请授权后同步和整理，本地录音仍会保存。',course_quota_exceeded:'当前课堂任务较多，录音仍保留在本机，可稍后同步。'};
  if(!messages[code])console.error('classroom_request_failed',error instanceof Error?error.name:'unknown');
  return json({error:{code:messages[code]?code:'classroom_unavailable',message:messages[code]??'暂时无法同步课堂，录音仍保留在本机。'}},code==='not_found'?404:code==='learner_changed'||code==='idempotency_conflict'||code==='source_stale'?409:code==='recording_native_unavailable'||code==='recording_duration_mismatch'?503:messages[code]?400:503);
 }
}
