import {withRequestLanguage} from '@/i18n/generation';
import {getCurrentIdentityServer} from '@/features/auth/current-identity-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {energyErrorResponse} from '@/features/energy/server';
import {DEFAULT_ENERGY_CONFIG,ENERGY_KINDS,energyCost,type EnergyKind,type EnergySnapshot} from '@/features/energy/model';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {parseJobEnvelope} from '@sushua/job-contracts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
async function dispatch(request:Request){
 let cookie:string|undefined;
 const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store',vary:'Cookie',...(cookie?{'set-cookie':cookie}:{})}});
 try{
  if(request.method==='POST'&&(request.headers.get('origin')!==new URL(process.env.APP_URL??request.url).origin||request.headers.get('sec-fetch-site')==='cross-site'))return json({error:{message:'请从速刷页面操作。'}},403);
  const identity=await getCurrentIdentityServer().resolve(request);if(identity.kind==='guest')cookie=identity.setCookie;
  const database=getPostgresServerRuntime();
  if(request.method==='GET'){
   const page=Number(new URL(request.url).searchParams.get('page')??1);
   if(!Number.isInteger(page)||page<1||page>5000)throw Error('invalid_request');
   const data=await database.withTenant(identity,async tx=>{
    const snapshot=(await tx.query<{data:EnergySnapshot}>('SELECT energy_read_v1($1) AS data',[page])).rows[0].data;
    return {...snapshot,pending:(await tx.query('SELECT energy_pending_v1() AS data')).rows[0].data};
   });return json({data});
  }
  if(Number(request.headers.get('content-length')??0)>2048)return json({error:{message:'请求过大。'}},413);
  const text=await request.text();if(text.length>2048)throw Error('invalid_request');const body=JSON.parse(text);
  if(body?.action==='quote'&&Object.keys(body).sort().join(',')==='action,kind,quantity'&&ENERGY_KINDS.includes(body.kind)&&Number.isSafeInteger(body.quantity)&&body.quantity>=0&&body.quantity<=86400000){
   const snapshot=await database.withTenant(identity,async tx=>(await tx.query<{data:EnergySnapshot}>('SELECT energy_read_v1() AS data')).rows[0].data);
   const points=snapshot.unlimited?0:energyCost({...DEFAULT_ENERGY_CONFIG,prices:snapshot.prices},body.kind as EnergyKind,body.quantity);
   return json({data:{points,available:snapshot.daily+snapshot.bonus,sufficient:snapshot.unlimited||snapshot.daily+snapshot.bonus>=points,unlimited:snapshot.unlimited,estimated:true}});
  }
  if(body?.action==='confirm'&&['action,id','action,id,work'].includes(Object.keys(body).sort().join(','))&&typeof body.id==='string'&&/^[a-f0-9-]{36}$/.test(body.id)){
   const work=body.work;
   if(work&&(!['course','work','job'].includes(work.source)||typeof work.id!=='string'||!/^[a-f0-9-]{36}$/.test(work.id)||Object.keys(work).sort().join(',')!=='id,source'))throw Error('invalid_request');
   const jobs=await database.withTenant(identity,async tx=>(await tx.query<{data:Array<Record<string,unknown>>}>(work?'SELECT energy_resume_work_v1($1,$2,$3) AS data':'SELECT energy_resume_v1($1) AS data',work?[body.id,work.source,work.id]:[body.id])).rows[0].data);
   for(const j of jobs)await getJobDispatcherServer().dispatch(parseJobEnvelope({schemaVersion:j.schema_version,id:j.id,type:j.type,workspaceId:j.workspace_id,learnerId:j.learner_id,resourceId:j.resource_id,idempotencyKey:j.idempotency_key,traceId:j.trace_id,requestedAt:new Date(String(j.requested_at)).toISOString(),priority:j.priority,budget:j.budget}));
   return json({data:{resumed:true}});
  }
  throw Error('invalid_request');
 }catch(error){const response=energyErrorResponse(error);if(response){if(cookie)response.headers.set('set-cookie',cookie);return response;}
  const message=error instanceof Error?error.message:'';
  return json({error:{code:message.startsWith('invalid')?'invalid_request':'energy_unavailable',message:message.startsWith('invalid')?'请检查输入。':'体力暂时无法读取，请稍后重试。'}},message.startsWith('invalid')?400:503);
 }
}
export const GET=withRequestLanguage(dispatch);
export const POST=withRequestLanguage(dispatch);
