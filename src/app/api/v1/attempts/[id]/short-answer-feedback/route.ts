import {withRequestLanguage} from '@/i18n/generation';
import {readCourseBody} from '@/features/courses/request-body';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {createShortAnswerFeedback} from '@/features/quiz/short-answer-feedback';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {uuid} from '@/features/courses/classroom-store';
export const runtime='nodejs';export const dynamic='force-dynamic';
async function handle(request:Request,context:{params:Promise<{id:string}>}){
 let cookie:string|undefined;
 const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store',...(cookie?{'set-cookie':cookie}:{})}});
 try{
  if(!isFeatureEnabled('course_space_v2'))return json({error:{message:'练习暂不可用。'}},404);
  if(request.method==='POST'&&request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin)return json({error:{message:'请从速刷页面操作。'}},403);
  const identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  if(request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
  const {id}=await context.params,query=new URL(request.url).searchParams,body=request.method==='POST'?JSON.parse((await readCourseBody(request,40000)).toString()):{};
  if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).some(k=>!['workspaceId','questionVersionId','answer','retry'].includes(k)))throw Error('invalid_request');
  const workspaceId=body.workspaceId??query.get('workspaceId'),questionVersionId=body.questionVersionId??query.get('questionVersionId');
  if(!uuid(id)||!uuid(workspaceId)||!uuid(questionVersionId))throw Error('invalid_request');
  const service=createShortAnswerFeedback(getPostgresServerRuntime()),a={learnerId:identity.learnerId,workspaceId};
  const feedbackId=query.get('feedbackId');if(feedbackId&&!uuid(feedbackId))throw Error('invalid_request');
  const result=request.method==='GET'?await service.read(a,id,questionVersionId,feedbackId??undefined):await service.schedule(a,{attemptId:id,questionVersionId,answer:body.answer,key:request.headers.get('idempotency-key')??'',retry:body.retry===true});
  return json({data:result});
 }catch(e){const code=e instanceof Error?e.message:'';const messages:Record<string,string>={learner_changed:'学习身份已变化，请刷新页面。',not_found:'题目或练习不可用。',invalid_request:'请检查作答后重试。',sources_not_ready:'评价依据不足，可以对照参考答案自评。',tutor_sources_unavailable:'原文暂不可用，可以对照参考答案自评。',course_quota_exceeded:'当前任务较多，请稍后重试。',ai_consent_required:'请先完成 AI 使用授权。',idempotency_conflict:'这次作答已经变化，请重新提交。'};return json({error:{code,message:messages[code]??'反馈暂未完成，作答仍保留，可以自评。'}},code==='not_found'?404:code==='learner_changed'||code==='idempotency_conflict'?409:messages[code]?400:503);}
}
export const GET=withRequestLanguage(handle);export const POST=withRequestLanguage(handle);
