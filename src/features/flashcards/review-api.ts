import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createReviewSubmitModule} from './review-submit-module';
import type {ReviewRating} from './fsrs-adapter';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function createReviewHandler(input:{enabled:boolean;publicOrigin?:string;
  identity?:{resolve(request:Request):Promise<CurrentIdentity>};reviews?:ReturnType<typeof createReviewSubmitModule>}){
  return async(request:Request):Promise<Response>=>{
    if(!input.enabled)return error(404,'not_found',false);
    let origin:string;
    try{origin=new URL(input.publicOrigin??request.url).origin;}catch{return error(503,'review_unavailable',true);}
    if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return error(403,'origin_not_allowed',false);
    const key=request.headers.get('idempotency-key');
    if(!key||key.length>200||key.trim()!==key)return error(400,'idempotency_key_required',false);
    const expected=request.headers.get('x-sushua-learner-id');
    if(!expected||!uuid.test(expected))return error(400,'expected_learner_required',false);
    let body:unknown;
    try{body=await readBody(request);}catch(caught){return caught instanceof Error&&caught.message==='body_too_large'?error(413,'body_too_large',false):error(400,'invalid_json',false);}
    const parsed=parse(body,key);if(!parsed)return error(400,'invalid_review_request',false);
    if(!input.identity||!input.reviews)return error(503,'review_unavailable',true);
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      // Stale-page precondition only; the authenticated Cookie supplies identity.
      if(current.learnerId!==expected)return cookie(error(409,'learner_identity_changed',false));
      const result=await input.reviews.submit({learnerId:current.learnerId},parsed);
      return cookie(privateResponse({data:{log_id:result.logId,workspace_id:parsed.workspaceId,flashcard_id:parsed.flashcardId,
        flashcard_version_id:parsed.flashcardVersionId,revision:result.revision,evidence:result.evidence},
        meta:{request_id:uuidv7(),schema_version:'sushua.api.v1',learner_id:current.learnerId,idempotent_replay:result.status==='replayed'}},200));
    }catch(caught){
      const code=caught instanceof Error?caught.message:'';
      if(code==='review_card_not_found')return cookie(error(404,'not_found',false));
      if(code==='review_idempotency_conflict')return cookie(error(409,'idempotency_conflict',false));
      if(['review_revision_conflict','review_card_version_conflict','review_scheduler_version_conflict'].includes(code))return cookie(error(409,code,false));
      if(['invalid_review_time','invalid_fsrs_time','fsrs_review_out_of_order'].includes(code))return cookie(error(400,'invalid_review_time',false));
      if(code==='invalid_review_request'||code==='invalid_fsrs_rating')return cookie(error(400,'invalid_review_request',false));
      return cookie(error(503,'review_unavailable',true));
    }
    function cookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}
function parse(value:unknown,clientKey:string){
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const body=value as Record<string,unknown>;
  if(Object.keys(body).some(key=>!['workspace_id','flashcard_id','flashcard_version_id','base_revision','rating','reviewed_at'].includes(key)))return;
  if(![body.workspace_id,body.flashcard_id,body.flashcard_version_id].every(id=>typeof id==='string'&&uuid.test(id))
    ||!Number.isSafeInteger(body.base_revision)||(body.base_revision as number)<0
    ||!['again','hard','good','easy'].includes(body.rating as string)||typeof body.reviewed_at!=='string'||body.reviewed_at.length>40)return;
  return {workspaceId:body.workspace_id as string,flashcardId:body.flashcard_id as string,flashcardVersionId:body.flashcard_version_id as string,
    baseRevision:body.base_revision as number,rating:body.rating as ReviewRating,reviewedAt:body.reviewed_at,clientKey};
}
async function readBody(request:Request):Promise<unknown>{
  if(!request.body)throw new Error('invalid_json');
  const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>8192){await reader.cancel();throw new Error('body_too_large');}
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }finally{reader.releaseLock();}
}
function privateResponse(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function error(status:number,code:string,retryable:boolean){
  const messages:Record<string,string>={review_revision_conflict:'复习进度已在其他页面更新，请重新读取。',
    review_card_version_conflict:'卡片内容已变化，请重新读取后复习。',learner_identity_changed:'学习身份已变化，请重新读取页面。',
    idempotency_conflict:'这次请求的内容与原记录不同，请先核对原复习记录。',invalid_review_time:'复习时间无效，请检查设备时间。',
    review_unavailable:'暂时无法确认复习保存结果，请保留原请求后重试。'};
  return privateResponse({error:{code,message:messages[code]??'复习请求无法处理，请检查参数或访问权限。',retryable},request_id:uuidv7()},status);
}
