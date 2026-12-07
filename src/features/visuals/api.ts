import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {readCourseBody} from '@/features/courses/request-body';
import {courseMediaUrl} from '@/features/courses/media-storage';
import {energyErrorResponse} from '@/features/energy/server';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {createVisualStore,validVisualId,visualProjection} from './store';

const messages:Record<string,string>={not_found:'图解不存在或已移除。',invalid_request:'请检查图解内容后重试。',visual_too_large:'这篇笔记较长，请选择需要理解的段落生成图解。',version_conflict:'笔记已更新，图解仍保留。请基于当前版本重新生成后插入。',idempotency_conflict:'请求内容已变化，请重新提交。',visual_not_ready:'图解尚未准备好，请稍后再试。',course_quota_exceeded:'当前处理任务较多，请稍后再试。',ai_consent_required:'请先开启 AI 功能。',learner_changed:'学习身份已变化，请刷新页面。',sources_not_ready:'相关原文已变化，请重新打开笔记生成图解。'};
export async function visualRoute(request:Request,path:string[]=[]){
 let cookie:string|undefined;
 try{
  if(request.method!=='GET'&&(request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin))return Response.json({error:{message:'请从速刷页面操作。'}},{status:403});
  if(!['GET','POST'].includes(request.method))return new Response(null,{status:405});
  const identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  if(request.headers.get('x-expected-learner-id')&&request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
  const learnerId=identity.learnerId,runtime=getPostgresServerRuntime(),store=createVisualStore(runtime),url=new URL(request.url);let data:unknown;
  if(path.length&&(!(path[0]==='search'&&path.length===1&&request.method==='POST')&&!validVisualId(path[0])||path.length>2))throw Error('invalid_request');
  if(request.method==='GET'){
   if(!path.length)throw Error('invalid_request');
   else{
    const visual=await store.read(learnerId,path[0]);
    if(path[1]==='media'){
     if(!visual.image_key)throw Error('visual_not_ready');
     const location=await courseMediaUrl(visual.image_key,{filename:'学习图解.png',download:url.searchParams.get('download')==='1',expiresIn:300});
     return new Response(null,{status:302,headers:{location,'cache-control':'private, no-store',...(cookie?{'set-cookie':cookie}:{})}});
    }
    if(path.length!==1)throw Error('not_found');data=visualProjection(visual);
   }
  }else{
   const body=JSON.parse((await readCourseBody(request,30000)).toString('utf8'));
   if(path[0]==='search'){if(!body||!body.target||typeof body.target!=='object')throw Error('invalid_request');data=await store.latest(learnerId,body.target);}
   else if(!path.length){if(!body||typeof body.instruction!=='string'||!body.target||typeof body.target!=='object')throw Error('invalid_request');data=await store.schedule(learnerId,body.target,body.instruction,request.headers.get('idempotency-key')??'',body.parentId);}
   else if(path[1]==='insert')data=await store.insert(learnerId,path[0]);
   else if(path[1]==='resume'){
    const visual=await store.read(learnerId,path[0]);if(!visualProjection(visual).canResume)throw Error('visual_not_ready');
    await runtime.withTenant({learnerId,workspaceId:visual.workspace_id},async tx=>{
     await requireSiteOrTaskConsent(tx,learnerId,undefined);
     await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-budget:'+learnerId]);
     const active=(await tx.query<{count:number}>("SELECT count(*)::int AS count FROM course_jobs WHERE learner_id=$1 AND state IN('queued','running')",[learnerId])).rows[0];if(active.count>=3)throw Error('course_quota_exceeded');
     await tx.query("UPDATE course_jobs SET state='queued',error=NULL,lease_token=NULL,run_after=now() WHERE id=$1 AND learner_id=$2 AND state='failed' AND attempt<3 AND EXISTS(SELECT 1 FROM learning_visuals WHERE id=$1 AND (image_key IS NOT NULL OR checkpoint ? 'imageData') AND NOT(checkpoint ? 'pending'))",[visual.id,learnerId]);
    });data=visualProjection(await store.read(learnerId,path[0]));
   }
   else throw Error('not_found');
  }
  return Response.json({data},{headers:{'cache-control':'private, no-store',...(cookie?{'set-cookie':cookie}:{})}});
 }catch(error){
  const energy=energyErrorResponse(error);if(energy){if(cookie)energy.headers.set('set-cookie',cookie);return energy;}
  const code=error instanceof Error?error.message:'unknown';const message=messages[code]??(code==='visual_receipt_unknown'?'上次生成的结果尚未确认，已保留记录，请稍后处理。':'图解暂时未能完成，请重试。');
  return Response.json({error:{code,message}},{status:code==='not_found'?404:code.includes('conflict')||code==='visual_receipt_unknown'?409:400,headers:{'cache-control':'no-store',...(cookie?{'set-cookie':cookie}:{})}});
 }
}
