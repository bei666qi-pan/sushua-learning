import {isLocale} from '@/i18n/locale';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {readCourseBody} from '@/features/courses/request-body';
import {parseDataOperation,validId,type DataOperation} from './model';
import {dataStorage} from './storage';
const projection=`id,kind,scope,state,course_ids AS "courseIds",created_at AS "createdAt",expires_at AS "expiresAt",error`;
export async function dataManagementRoute(request:Request,id?:string,action?:string){
 if(!isFeatureEnabled('course_space_v2'))return Response.json({error:{message:'数据管理尚未启用。'}},{status:404});
 let cookie:string|undefined;
 function json(body:unknown,status=200){return Response.json(body,{status,headers:{'cache-control':'private, no-store',vary:'Cookie',...(cookie?{'set-cookie':cookie}:{})}});}
 try{
  if(id&&!validId(id))throw Error('invalid_request');
  if(request.method!=='GET'&&request.method!=='POST')return json({error:{message:'不支持此操作。'}},405);
  if(request.method==='POST'&&(request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin||request.headers.get('sec-fetch-site')==='cross-site'))return json({error:{message:'请从速刷页面操作。'}},403);
  const identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  const runtime=getPostgresServerRuntime();
  if(request.method==='POST'){
   if(!request.headers.get('content-type')?.startsWith('application/json'))throw Error('invalid_request');
   if(id){if(action!=='retry')throw Error('invalid_request');await runtime.withTenant(identity,tx=>tx.query('SELECT retry_learning_data_v1($1)',[id]));return json({data:{id}});}
   const key=request.headers.get('idempotency-key');if(!validId(key))throw Error('invalid_request');
   const input=parseDataOperation(JSON.parse((await readCourseBody(request,64000)).toString('utf8')));
   const exportLocale=request.headers.get('x-sushua-ui-locale');if(input.kind!=='delete'&&isLocale(exportLocale)&&exportLocale!=='zh-CN')Object.assign(input,{exportLocale});
   const result=await runtime.withTenant(identity,tx=>tx.query<{data:{id:string}}>('SELECT request_learning_data_v1($1,$2) AS data',[key,JSON.stringify(input)]));return json({data:result.rows[0].data},202);
  }
  if(!id){const result=await runtime.withTenant(identity,async tx=>({items:(await tx.query<DataOperation>(`SELECT ${projection} FROM learning_data_operations WHERE learner_id=$1 AND (id IN (SELECT id FROM learning_data_operations WHERE learner_id=$1 ORDER BY created_at DESC LIMIT 100) OR id=(SELECT id FROM learning_data_operations WHERE learner_id=$1 AND kind='delete' AND scope='all' ORDER BY created_at DESC LIMIT 1)) ORDER BY created_at DESC`,[identity.learnerId])).rows,erasedCourseIds:(await tx.query<{workspace_id:string}>('SELECT workspace_id FROM learning_data_erased_courses WHERE learner_id=$1',[identity.learnerId])).rows.map(r=>r.workspace_id)}));return json({data:{...result,learnerId:identity.learnerId}});}
  const row=await runtime.withTenant(identity,async tx=>(await tx.query<DataOperation&{object_key:string|null}>(`SELECT ${projection},object_key FROM learning_data_operations WHERE learner_id=$1 AND id=$2`,[identity.learnerId,id])).rows[0]);
  if(!row)throw Error('not_found');
  if(action==='download'){
   if(row.kind==='delete'||row.state!=='complete'||!row.object_key||!row.expiresAt||new Date(row.expiresAt).getTime()<=Date.now())throw Error('export_expired');
   // Stream through the authenticated application, never expose a long-lived signed download link.
   const bytes=await dataStorage().read(row.object_key);
   const available=await runtime.withTenant(identity,tx=>tx.query("SELECT id FROM learning_data_operations WHERE id=$1 AND learner_id=$2 AND state='complete' AND expires_at>now()",[id,identity.learnerId]));if(!available.rowCount)throw Error('export_expired');
   return new Response(new Uint8Array(bytes),{headers:{'content-type':'application/zip','content-disposition':`attachment; filename="sushua-${row.kind}-${id}.zip"`,'cache-control':'private, no-store',vary:'Cookie',...(cookie?{'set-cookie':cookie}:{})}});
  }
  return json({data:Object.fromEntries(Object.entries(row).filter(([key])=>key!=='object_key'))});
 }catch(error){const code=error instanceof Error?error.message:'';const messages:Record<string,string>={invalid_request:'请检查所选课程后重试。',confirmation_required:'请输入正确的确认文字。',shared_recording_prefix_in_use:'共享课程中的录音仍被其他成员使用，暂时无法安全清理，请联系支持。',invalid_recording_storage_key:'部分录音无法安全清理，请联系支持。',not_found:'操作不存在或你没有访问权限。',idempotency_conflict:'这次操作已提交，请刷新查看结果。',deletion_pending:'已有删除任务待完成，请在操作记录中查看或重试。',rate_limited:'操作较频繁，请稍后再试。',export_expired:'导出文件已过期或不可用，请重新导出。'};return json({error:{message:messages[code]??'暂时无法完成操作，请稍后重试。'}},code==='not_found'?404:code==='export_expired'?410:messages[code]?400:503);}
}
