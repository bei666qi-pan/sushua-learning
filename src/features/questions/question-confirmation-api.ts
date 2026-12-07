import {v7 as uuidv7} from 'uuid';
import type {createQuestionConfirmationModule} from './question-confirmation-module';
type Identity={learnerId:string;kind:'guest';setCookie:string}|{learnerId:string;kind:'user';userId:string};

export function createQuestionConfirmationHandler(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<Identity>};confirmations?:ReturnType<typeof createQuestionConfirmationModule>}) {
  return async(request:Request,questionId:string)=>{
    if(!input.enabled) return error(404,'not_found');
    let origin:string;try{origin=new URL(input.publicOrigin??request.url).origin;}catch{return error(503,'confirmation_unavailable');}
    if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site') return error(403,'origin_not_allowed');
    const questionVersionId=request.headers.get('if-match');
    const idempotencyKey=request.headers.get('idempotency-key')?.trim();
    if(!uuid(questionId)||!uuid(questionVersionId)||!idempotencyKey||idempotencyKey.length>200) return error(400,'invalid_confirmation_request');
    let body:unknown;try{body=await request.json();}catch{return error(400,'invalid_json');}
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!('reviewed' in body)||body.reviewed!==true) return error(400,'explicit_review_required');
    if(!input.identity||!input.confirmations) return error(503,'confirmation_unavailable');
    let identity:Identity|undefined;
    try {
      identity=await input.identity.resolve(request);
      const data=await input.confirmations.confirm({learnerId:identity.learnerId},{questionId,questionVersionId,idempotencyKey,reviewed:true});
      return cookie(Response.json({data,meta:{request_id:uuidv7(),schema_version:'sushua.api.v1'}}));
    }catch(caught){
      const code=caught instanceof Error?caught.message:'';
      if(['question_not_found','question_version_not_found'].includes(code)) return cookie(error(404,'not_found'));
      if(['question_version_conflict','confirmation_idempotency_conflict'].includes(code)) return cookie(error(409,code));
      if(code==='question_source_invalid'||code.startsWith('invalid_confirmation_question:')) return cookie(error(422,'question_review_required'));
      return cookie(error(503,'confirmation_unavailable'));
    }
    function cookie(response:Response){if(identity?.kind==='guest') response.headers.set('set-cookie',identity.setCookie);return response;}
  };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
function error(status:number,code:string){return Response.json({error:{code,message:status===409?'题目版本已变化，请重新核对':status===422?'题目或来源需要修正，请重新核对':'暂未完成确认，请检查请求后重试',retryable:status===503},request_id:uuidv7()},{status});}
