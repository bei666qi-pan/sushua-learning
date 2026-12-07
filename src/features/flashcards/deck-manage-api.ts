import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createFlashcardDeckManager} from './deck-manage-module';
import {isRecord,isUuid,isValidDeckTitle,readJsonBody} from './validation';

type Deps={enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};decks?:ReturnType<typeof createFlashcardDeckManager>};

/** GET/PATCH/DELETE /api/v1/flashcard-decks/[id]：详情（含统计）、重命名、软删。 */
export function createFlashcardDeckManageHandler(input:Deps){
  return async(request:Request,deckId:string):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    if(!isUuid(deckId))return fail(404,'not_found');
    const method=request.method.toUpperCase();
    if(!['GET','PATCH','DELETE'].includes(method))return fail(405,'method_not_allowed');
    if(request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
    const expected=request.headers.get('x-sushua-learner-id');
    if(expected!==null&&!isUuid(expected))return fail(400,'invalid_deck_request');
    let workspaceId:string|null=null,title:string|undefined;
    if(method==='GET'){
      workspaceId=new URL(request.url).searchParams.get('workspace_id');
      if(!isUuid(workspaceId))return fail(400,'invalid_deck_query');
    }else{
      if(method==='PATCH'){
        let origin:string;try{origin=new URL(input.publicOrigin??'').origin;}catch{return fail(503,'deck_unavailable');}
        if(request.headers.get('origin')!==origin)return fail(403,'origin_not_allowed');
      }
      if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return fail(415,'invalid_deck_request');
      let body:unknown;try{body=await readJsonBody(request,8192);}catch(cause){return fail(cause instanceof Error&&cause.message==='too_large'?413:400,'invalid_deck_request');}
      const allowed=method==='PATCH'?['workspace_id','title']:['workspace_id'];
      if(!isRecord(body)||Object.keys(body).some(key=>!allowed.includes(key))||!isUuid(body.workspace_id))return fail(400,'invalid_deck_request');
      workspaceId=body.workspace_id;
      if(method==='PATCH'){
        if(typeof body.title!=='string'||!isValidDeckTitle(body.title.trim()))return fail(400,'invalid_deck_request');
        title=body.title.trim();
      }
    }
    if(!input.identity||!input.decks)return fail(503,'deck_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(expected&&current.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const actor={learnerId:current.learnerId};
      if(method==='GET'){
        const detail=await input.decks.detail(actor,{workspaceId,deckId});
        return withCookie(json({data:detail,meta:meta(current,workspaceId)},200));
      }
      if(method==='PATCH'){
        const deck=await input.decks.rename(actor,{workspaceId,deckId,title:title!});
        return withCookie(json({data:deck,meta:meta(current,workspaceId)},200));
      }
      const result=await input.decks.remove(actor,{workspaceId,deckId});
      return withCookie(json({data:result,meta:meta(current,workspaceId)},200));
    }catch(cause){
      const code=cause instanceof Error?cause.message:'';
      const known:Record<string,[number,string]>={flashcard_deck_not_found:[404,'not_found'],flashcard_deck_title_conflict:[409,'deck_title_conflict'],
        invalid_flashcard_deck_request:[400,'invalid_deck_request'],invalid_deck_query:[400,'invalid_deck_query']};
      const [status,mapped]=known[code]??[503,'deck_unavailable'];
      return withCookie(fail(status,mapped));
    }
    function withCookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}
function meta(current:CurrentIdentity,workspaceId:string){
  return {request_id:uuidv7(),schema_version:'sushua.api.v1',learner_id:current.learnerId,workspace_id:workspaceId};
}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){
  const messages:Record<string,string>={not_found:'卡组不存在或当前身份没有管理权限。',deck_title_conflict:'已有同名卡组，请换一个名称。',
    invalid_deck_request:'请提供有效的卡组名称（不超过200字）。',invalid_deck_query:'卡组查询参数无效。',
    learner_identity_changed:'学习身份已变化，请重新读取页面。',deck_unavailable:'暂时无法完成卡组操作，请重试。',
    origin_not_allowed:'请求来源不被允许。',method_not_allowed:'不支持的请求方式。'};
  return json({error:{code,message:messages[code]??'暂时无法完成卡组操作，请重试。',retryable:status===503},request_id:uuidv7()},status);
}
