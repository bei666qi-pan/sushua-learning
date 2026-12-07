import {capacityResponse} from '../capacity/server';
import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '@/features/auth/current-identity';
import type {JobDispatcher} from '../jobs/job-dispatcher';
import type {createAnswerQualityRequestModule} from './answer-quality-request-module';
import type {AnswerQualitySummary} from './answer-quality-review';

type Requests=Pick<ReturnType<typeof createAnswerQualityRequestModule>,'schedule'|'readLatest'>;

export function createAnswerQualityHandlers(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};requests?:Requests;dispatcher?:Pick<JobDispatcher,'dispatch'>}){
 return {
  async GET(request:Request,workspaceId:string){
   if(!input.enabled)return fail(404,'not_found','此功能暂未开放');
   if(!uuid(workspaceId))return fail(400,'invalid_request','资料标识无效');
   const documentVersionId=new URL(request.url).searchParams.get('document')??undefined;
   if(!documentVersionId||!uuid(documentVersionId))return fail(400,'invalid_request','资料标识无效');
   if(!input.identity||!input.requests)return fail(503,'unavailable','复核服务暂不可用');
   const current=await input.identity.resolve(request);
   try{
    const latest=await input.requests.readLatest({learnerId:current.learnerId,workspaceId},documentVersionId);
    return cookie(current,Response.json({data:latest?payload(latest.job.id,latest.job.resourceId,latest.state,latest.questionVersionIds,latest.results):null,meta:{schema_version:'sushua.api.v1',request_id:uuidv7(),learner_id:current.learnerId}}));
   }catch(error){return cookie(current,mapped(error));}
  },
  async POST(request:Request,workspaceId:string){
   if(!input.enabled)return fail(404,'not_found','此功能暂未开放');
   if(!uuid(workspaceId))return fail(400,'invalid_request','资料标识无效');
   let origin:string;try{origin=new URL(input.publicOrigin??request.url).origin;}catch{return fail(503,'unavailable','复核服务暂不可用');}
   if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed','请求来源无效');
   if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return fail(400,'invalid_request','请求格式无效');
   let body:unknown;try{body=await request.json();}catch{return fail(400,'invalid_request','请求格式无效');}
   if(!record(body)||Object.keys(body).some(key=>!['documentVersionId','ai_consent','questionVersionIds'].includes(key))||!uuid(body.documentVersionId))return fail(400,'invalid_request','复核设置无效');
   if(body.questionVersionIds!==undefined&&(!Array.isArray(body.questionVersionIds)||!body.questionVersionIds.length||body.questionVersionIds.length>100||!body.questionVersionIds.every(uuid)))return fail(400,'invalid_request','请选择需要复核的题目');
   if(body.ai_consent!==undefined&&typeof body.ai_consent!=='boolean')return fail(400,'invalid_request','复核设置无效');
   const key=request.headers.get('idempotency-key');
   if(key!==null&&(key.trim()!==key||key.length<1||key.length>200))return fail(400,'invalid_request','复核设置无效');
   if(!input.identity||!input.requests||!input.dispatcher)return fail(503,'unavailable','复核服务暂不可用');
   const current=await input.identity.resolve(request);
   const expected=request.headers.get('x-sushua-learner-id');
   if(expected&&expected!==current.learnerId)return cookie(current,fail(409,'learner_identity_changed','学习身份已变化，请重新操作'));
   try{
    const result=await input.requests.schedule({learnerId:current.learnerId,workspaceId},{documentVersionId:body.documentVersionId,...(Array.isArray(body.questionVersionIds)?{questionVersionIds:body.questionVersionIds as string[]}:{}),...(body.ai_consent===true?{consent:true}:{}),...(key?{idempotencyKey:key}:{})});
    await input.dispatcher.dispatch(result.job);
    return cookie(current,Response.json({data:{...payload(result.job.id,result.job.resourceId,'queued',result.questionVersionIds,null),status_url:`/api/v1/jobs/${result.job.id}`,stream_url:`/api/v1/jobs/${result.job.id}/stream`},meta:{schema_version:'sushua.api.v1',request_id:uuidv7(),learner_id:current.learnerId,idempotent_replay:result.status==='replayed'}},{status:202}));
   }catch(error){return cookie(current,mapped(error));}
  },
 };
}

function payload(jobId:string,resourceId:string,state:string,questionVersionIds:string[],results:AnswerQualitySummary|null){
 return {
  job_id:jobId,resource_id:resourceId,state,question_count:questionVersionIds.length,question_version_ids:questionVersionIds,
  ...(results?{agreed:results.agreed,disagreed:results.disagreed,manual_review_required:results.manualReviewRequired,disagreed_version_ids:results.disagreedVersionIds}:{}),
 };
}
function mapped(error:unknown){const overload=capacityResponse(error);if(overload)return overload;
 const code=error instanceof Error?error.message:'';
 if(code==='ai_consent_required'||code==='external_ai_consent_required')return fail(400,'ai_consent_required','请先完成 AI 使用授权');
 if(code==='invalid_answer_quality_request')return fail(400,'invalid_request','选中的题目已变化，请重新选择');
 if(code==='answer_quality_empty')return fail(422,'answer_quality_empty','这份资料还没有可复核的 AI 题目');
 if(code==='job_workspace_forbidden'||code==='learning_not_found')return fail(404,'not_found','资料不可用');
 if(code==='job_idempotency_conflict')return fail(409,'idempotency_conflict','复核请求已变化，请重试');
 return fail(503,'unavailable','暂时无法启动答案复核');
}
function cookie(identity:CurrentIdentity,response:Response){if(identity.kind==='guest')response.headers.set('set-cookie',identity.setCookie);response.headers.set('cache-control','private, no-store');return response;}
function fail(status:number,code:string,message:string){return Response.json({error:{code,message,retryable:status===503},request_id:uuidv7()},{status});}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
