import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createCardConfirmationModule} from './card-confirmation-module';

export function createCardConfirmationHandler(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};confirmations?:ReturnType<typeof createCardConfirmationModule>}){
  return async(request:Request,cardId:string):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    let origin:string;try{origin=new URL(input.publicOrigin??'').origin;}catch{return fail(503,'confirmation_unavailable');}
    if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
    const versionId=request.headers.get('if-match'),expected=request.headers.get('x-sushua-learner-id');
    if(!uuid(cardId)||!uuid(versionId)||!uuid(expected))return fail(400,'invalid_card_confirmation');
    if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return fail(415,'invalid_card_confirmation');
    let body:unknown;try{body=await request.json();}catch{return fail(400,'invalid_card_confirmation');}
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==2
      ||!('workspace_id' in body)||!uuid(body.workspace_id)||!(('reviewed' in body&&body.reviewed===true)||('intent' in body&&body.intent==='use_generated')))return fail(400,'explicit_review_required');
    if(!input.identity||!input.confirmations)return fail(503,'confirmation_unavailable');
    let identity:CurrentIdentity|undefined;
    try{
      identity=await input.identity.resolve(request);
      if(identity.learnerId!==expected)return cookie(fail(409,'learner_identity_changed'));
      const data=await input.confirmations.confirm({learnerId:identity.learnerId},{workspaceId:body.workspace_id,cardId,versionId,...('intent' in body?{useGenerated:true}:{reviewed:true})});
      return cookie(json({data,meta:{schema_version:'sushua.api.v1',request_id:uuidv7(),learner_id:identity.learnerId}},200));
    }catch(cause){
      const code=cause instanceof Error?cause.message:'';
      const statuses:Record<string,number>={flashcard_not_found:404,flashcard_version_conflict:409,flashcard_not_confirmable:422,invalid_card_source:422};
      return cookie(fail(statuses[code]??503,statuses[code]?code:'confirmation_unavailable'));
    }
    function cookie(response:Response){if(identity?.kind==='guest')response.headers.set('set-cookie',identity.setCookie);return response;}
  };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){return json({error:{code,message:status===409?'卡片版本或学习身份已变化，请重新读取。':status===422?'卡片或来源需要修正，暂不能加入复习。':status===400?'请选择要使用的当前闪卡。':'暂未完成确认，请检查后重试。',retryable:status===503},request_id:uuidv7()},status);}
