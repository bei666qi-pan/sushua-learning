import {capacityResponse} from '../capacity/server';
import {isGenerationDifficulty} from '../generation/difficulty';
import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {JobDispatcher} from '../jobs/job-dispatcher';
import type {createFlashcardGenerationRequestModule} from './generation-request-module';

export function createFlashcardGenerationHandler(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};requests?:Pick<ReturnType<typeof createFlashcardGenerationRequestModule>,'schedule'>;dispatcher?:Pick<JobDispatcher,'dispatch'>}){
 return async(request:Request,deckId:string):Promise<Response>=>{
  if(!input.enabled)return fail(404,'not_found');
  let origin:string;try{origin=new URL(input.publicOrigin??'').origin;}catch{return fail(503,'generation_unavailable');}
  if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
  const key=request.headers.get('idempotency-key'),expected=request.headers.get('x-sushua-learner-id');
  if(!uuid(deckId)||!uuid(expected)||!key||key.trim()!==key||key.length>200)return fail(400,'invalid_generation_request');
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return fail(415,'invalid_generation_request');
  let body:unknown;try{body=await request.json();}catch{return fail(400,'invalid_generation_request');}
  if(!record(body)||Object.keys(body).some(k=>!['workspace_id','document_version_id','requested_count','difficulty','ai_consent','budget'].includes(k))
   ||!uuid(body.workspace_id)||!uuid(body.document_version_id)||!Number.isSafeInteger(body.requested_count)||Number(body.requested_count)<1||Number(body.requested_count)>50||!record(body.budget))return fail(400,'invalid_generation_request');
  if(body.difficulty!==undefined&&!isGenerationDifficulty(body.difficulty))return fail(400,'invalid_generation_difficulty');
  if(body.ai_consent!==undefined&&typeof body.ai_consent!=='boolean')return fail(400,'invalid_generation_request');
  const maxTokens=body.budget.max_tokens,maxCostFen=body.budget.max_cost_fen;
  if(Object.keys(body.budget).some(k=>!['max_tokens','max_cost_fen'].includes(k))
   ||(maxTokens!==undefined&&(typeof maxTokens!=='number'||!Number.isSafeInteger(maxTokens)||maxTokens<0))
   ||(maxCostFen!==undefined&&(typeof maxCostFen!=='number'||!Number.isFinite(maxCostFen)||maxCostFen<0)))return fail(400,'invalid_generation_request');
  if(!input.identity||!input.requests||!input.dispatcher)return fail(503,'generation_unavailable');
  let identity:CurrentIdentity|undefined;
  try{
   identity=await input.identity.resolve(request);
   if(identity.learnerId!==expected)return cookie(fail(409,'learner_identity_changed'));
   const result=await input.requests.schedule({workspaceId:body.workspace_id,learnerId:identity.learnerId},{deckId,documentVersionId:body.document_version_id,requestedCount:Number(body.requested_count),...(body.difficulty===undefined?{}:{difficulty:body.difficulty}),...(body.ai_consent===true?{consent:true}:{}),idempotencyKey:key,
    budget:{...(maxTokens===undefined?{}:{maxTokens:maxTokens as number}),...(maxCostFen===undefined?{}:{maxCostFen:maxCostFen as number})}});
   await input.dispatcher.dispatch(result.job);
   return cookie(json({data:{job_id:result.job.id,resource_id:deckId,status_url:`/api/v1/jobs/${result.job.id}`,stream_url:`/api/v1/jobs/${result.job.id}/stream`},meta:{schema_version:'sushua.api.v1',request_id:uuidv7(),idempotent_replay:result.status==='replayed'}},202));
  }catch(error){
      const overload=capacityResponse(error);if(overload)return overload;
   const code=error instanceof Error?error.message:'';
   const status=code==='ai_consent_required'?400:code==='job_idempotency_conflict'?409:code==='flashcard_sources_unavailable'||code==='job_workspace_forbidden'?404:code==='insufficient_grounding'?422:503;
   return cookie(fail(status,status===503?'generation_unavailable':code));
  }
  function cookie(response:Response){if(identity?.kind==='guest')response.headers.set('set-cookie',identity.setCookie);return response;}
 };
}
function uuid(v:unknown):v is string{return typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);}
function record(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){return json({error:{code,message:status===503?'暂未确认任务投递，请使用原请求重试。':status===422?'资料不足，暂时无法生成闪卡。':status===409?'请求或身份已变化，请核对后重试。':'请检查资料、权限及 AI 使用同意。',retryable:status===503},request_id:uuidv7()},status);}
