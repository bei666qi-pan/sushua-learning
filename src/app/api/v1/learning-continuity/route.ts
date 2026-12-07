import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {readCourseBody} from '@/features/courses/request-body';
import {parsePreferences,validId} from '@/features/continuity/model';
import {readContinuity,writeContinuity} from '@/features/continuity/server';
export const runtime='nodejs';export const dynamic='force-dynamic';
async function route(request:Request){
 let cookie:string|undefined;const json=(value:unknown,status=200)=>Response.json(value,{status,headers:cookie?{'set-cookie':cookie}:{}});
 try{
  const identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  if(request.headers.get('x-expected-learner-id')!==identity.learnerId)throw Error('learner_changed');
  const runtime=getPostgresServerRuntime();if(request.method==='GET')return json({data:await readContinuity(runtime,identity.learnerId,new URL(request.url).searchParams.get('key')?.slice(0,300))});
  if(request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin)return json({error:{message:'请从速刷页面操作。'}},403);
  const input=JSON.parse((await readCourseBody(request,180000)).toString());
  if(!Number.isSafeInteger(input.revision)||input.revision<0)throw Error('invalid_request');
  if(input.preferences){const value=parsePreferences(input.preferences);const result=await runtime.withTenant({learnerId:identity.learnerId},async tx=>{
   await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[identity.learnerId+':preferences']);
   const current=(await tx.query<{value:unknown;revision:number}>('SELECT value,revision FROM learning_preferences WHERE learner_id=$1',[identity.learnerId])).rows[0]??{value:{},revision:0};
   if(current.revision!==input.revision)return {...current,conflict:true};
   return (await tx.query('INSERT INTO learning_preferences(learner_id,value) VALUES($1,$2) ON CONFLICT(learner_id) DO UPDATE SET value=learning_preferences.value||excluded.value,revision=learning_preferences.revision+1,updated_at=now() RETURNING value,revision',[identity.learnerId,JSON.stringify(value)])).rows[0];
  });return json({data:result});}
  if(!validId(input.mutationId)||input.status!==undefined&&!['active','complete'].includes(input.status)||input.defer!==undefined&&typeof input.defer!=='boolean')throw Error('invalid_request');
  return json({data:await writeContinuity(runtime,identity.learnerId,input)});
 }catch(error){const code=error instanceof Error?error.message:'';return json({error:{code,message:code==='learner_changed'?'学习身份已变化，请重新打开。':code==='not_found'?'这项学习已完成或暂不可用。':code==='invalid_request'?'学习位置无法保存，请重试。':'暂时无法同步，学习位置仍保存在本机。'}},code==='not_found'?404:code==='learner_changed'?409:code==='invalid_request'?400:503);}
}
export const GET=withRequestLanguage(route);export const POST=withRequestLanguage(route);
