import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {createTutorStore} from './store';
import {parseTutorRequest,tutorUuid} from './api';
export async function tutorRoute(request:Request):Promise<Response>{
 if(!isFeatureEnabled('grounded_explanations'))return Response.json({error:{message:'讲解功能尚未启用'}},{status:404});
 const url=new URL(request.url);
 if(request.method!=='GET'&&request.headers.get('origin')!==new URL(process.env.APP_URL??url.origin).origin)return Response.json({error:{message:'请从速刷页面操作'}},{status:403});
 const identity=await getCurrentIdentityServer().resolve(request);
 let response:Response;
 try{
  const expected=request.headers.get('x-expected-learner-id');if(expected&&expected!==identity.learnerId)throw new Error('tutor_identity_changed');
  const store=createTutorStore(getPostgresServerRuntime());
  if(request.method==='GET'){
   const q=url.searchParams.get('questionVersionId'),a=url.searchParams.get('attemptId');if(!tutorUuid(q)||!tutorUuid(a))throw new Error('tutor_invalid_request');
   response=Response.json({data:{items:await store.read(identity.learnerId,q,a)}});
  }else{
   const raw=await request.text();if(raw.length>4096)throw new Error('tutor_invalid_request');const body=JSON.parse(raw);
   if(request.method==='PATCH'){
    if(!body||Object.keys(body).some(k=>!['id','answer'].includes(k))||!tutorUuid(body.id)||typeof body.answer!=='string'||!/^[A-D]$/.test(body.answer))throw new Error('tutor_invalid_request');
    response=Response.json({data:await store.answer(identity.learnerId,body.id,body.answer)});
   }else{
    const key=request.headers.get('idempotency-key');if(!tutorUuid(key))throw new Error('tutor_invalid_request');
    const job=await store.schedule(identity.learnerId,parseTutorRequest(body),key);
    await getJobDispatcherServer().dispatch(job);response=Response.json({data:{id:job.id}},{status:202});
   }
  }
 }catch(error){
  const code=error instanceof Error?error.message:'';
  const messages:Record<string,string>={tutor_answer_required:'请先保存本题作答，再看完整讲解。',tutor_sources_unavailable:'原资料依据暂不可用，请先核对资料。',tutor_context_changed:'作答或原资料已变化，请重新查看本题。',tutor_focus_invalid:'这条讲解已不可用，请重新选择步骤。',tutor_identity_changed:'学习身份已变化，请刷新页面。',ai_consent_required:'请先完成全站 AI 使用授权。',tutor_rate_limited:'本小时讲解请求较多，请稍后继续。',tutor_answer_conflict:'这道补题已提交，请刷新查看结果。'};
  response=Response.json({error:{code:messages[code]?code:'tutor_request_failed',message:messages[code]??'本次操作未完成，请重试。'}},{status:code==='tutor_not_found'?404:code==='tutor_invalid_request'?400:409});
 }
 response.headers.set('cache-control','no-store');if(identity.kind==='guest')response.headers.set('set-cookie',identity.setCookie);return response;
}
