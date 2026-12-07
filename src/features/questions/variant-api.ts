import {capacityResponse} from '../capacity/server';
import {v7 as uuidv7,validate as isUuid} from 'uuid';
import type {JobEnvelope} from '@sushua/job-contracts';
import type {createVariantRequestModule} from './variant-request-module';

type Identity={learnerId:string;kind:'guest';setCookie:string}|{learnerId:string;kind:'user';userId:string};
export function createVariantHandler(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<Identity>};
  requests?:ReturnType<typeof createVariantRequestModule>;dispatcher?:{dispatch(job:JobEnvelope):Promise<unknown>}}) {
  return async(request:Request,questionId:string):Promise<Response>=>{
    if(!input.enabled) return error(404,'not_found',false);
    let origin:string;try{origin=new URL(input.publicOrigin??request.url).origin;}catch{return error(503,'variant_unavailable',true);}
    if(request.headers.get('origin')!==origin
      ||request.headers.get('sec-fetch-site')==='cross-site') return error(403,'origin_not_allowed',false);
    if(typeof questionId!=='string'||!isUuid(questionId)) return error(400,'invalid_question_id',false);
    const key=request.headers.get('idempotency-key')?.trim();
    if(!key||key.length>200) return error(400,'idempotency_key_required',false);
    const expectedLearner=request.headers.get('x-sushua-learner-id');
    if(!expectedLearner||!isUuid(expectedLearner))return error(400,'expected_learner_required',false);
    let body:unknown;try{body=await request.json();}catch{return error(400,'invalid_json',false);}
    const parsed=parse(body,key);
    if(!parsed) return error(400,'invalid_variant_request',false);
    if(!input.identity||!input.requests||!input.dispatcher) return error(503,'variant_unavailable',true);
    let current:Identity|undefined;
    try {
      current=await input.identity.resolve(request);
      // This is a stale-page precondition, never an authentication credential.
      if(current.learnerId!==expectedLearner)return cookie(error(409,'learner_identity_changed',false));
      const result=await input.requests.schedule({learnerId:current.learnerId},parsed,questionId);
      await input.dispatcher.dispatch(result.job);
      return cookie(Response.json({data:{job_id:result.job.id,resource_id:result.job.resourceId,
        status_url:`/api/v1/jobs/${result.job.id}`,stream_url:`/api/v1/jobs/${result.job.id}/stream`},
        meta:{request_id:uuidv7(),schema_version:'sushua.api.v1',idempotent_replay:result.status==='replayed'}},{status:202}));
    } catch(caught) {
      const overload=capacityResponse(caught);if(overload)return cookie(overload);
      const code=caught instanceof Error?caught.message:'';
      if(code==='variant_parent_not_found') return cookie(error(404,'not_found',false));
      if(code==='variant_idempotency_conflict'||code==='job_idempotency_conflict') return cookie(error(409,'idempotency_conflict',false));
      if(['variant_difficulty_unavailable','variant_parent_concepts_required','variant_parent_sources_required','variant_source_budget_exceeded'].includes(code)) return cookie(error(422,code,false));
      return cookie(error(503,'variant_unavailable',true));
    }
    function cookie(response:Response){if(current?.kind==='guest') response.headers.set('set-cookie',current.setCookie);return response;}
  };
}
function parse(value:unknown,idempotencyKey:string) {
  if(!record(value)||Object.keys(value).some(key=>!['parent_version_id','difficulty_delta','style','max_source_characters','ai_consent','budget'].includes(key))) return;
  if(value.ai_consent!==undefined&&(!record(value.ai_consent)||typeof value.ai_consent.generation!=='boolean'||typeof value.ai_consent.independent_validation!=='boolean'
    ||Object.keys(value.ai_consent).some(key=>!['generation','independent_validation'].includes(key)))) return;
  if(typeof value.parent_version_id!=='string'||!isUuid(value.parent_version_id)
    ||![-1,0,1].includes(value.difficulty_delta as number)||!['same_style','new_context'].includes(value.style as string)
    ||!integer(value.max_source_characters,1,20000)||!record(value.budget)) return;
  const {max_tokens:maxTokens,max_cost_fen:maxCostFen}=value.budget;
  if(Object.keys(value.budget).some(key=>!['max_tokens','max_cost_fen'].includes(key))
    ||(maxTokens!==undefined&&!integer(maxTokens,0,Number.MAX_SAFE_INTEGER))
    ||(maxCostFen!==undefined&&(typeof maxCostFen!=='number'||!Number.isFinite(maxCostFen)||maxCostFen<0))) return;
  return {parentVersionId:value.parent_version_id,difficultyDelta:value.difficulty_delta,style:value.style,
    maxSourceCharacters:value.max_source_characters,externalAiAllowed:true,idempotencyKey,
    budget:{...(maxTokens===undefined?{}:{maxTokens}),...(maxCostFen===undefined?{}:{maxCostFen})}};
}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function integer(value:unknown,min:number,max:number){return typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;}
function error(status:number,code:string,retryable:boolean){return Response.json({error:{code,message:status===503?'变式题任务暂时不可用，请稍后重试':'请求无法处理，请检查题目和参数',retryable},request_id:uuidv7()},{status});}
