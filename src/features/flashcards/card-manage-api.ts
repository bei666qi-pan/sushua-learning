import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createFlashcardManager} from './card-manage-module';
import {isRecord,isUuid,isValidCardContent,readJsonBody} from './validation';

type Cards=ReturnType<typeof createFlashcardManager>;
type Deps={enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};cards?:Cards};

const messages:Record<string,string>={not_found:'卡片或卡组不存在，或当前身份没有编辑权限。',invalid_card_request:'请提供有效的卡片内容，每面不超过20000字。',
  invalid_card_batch:'批量操作无效：请选择1-100张卡片。',invalid_flashcard_import:'导入内容无效：1-500条，每条包含正面和背面。',
  flashcard_version_conflict:'卡片已被修改，请重新读取后编辑。',learner_identity_changed:'学习身份已变化，请重新读取页面。',card_unavailable:'暂时无法完成卡片操作，请重试。',
  origin_not_allowed:'请求来源不被允许。',method_not_allowed:'不支持的请求方式。'};

/** PATCH/DELETE /api/v1/flashcards/[id]：编辑（版本化）与软删单卡。 */
export function createFlashcardManageHandler(input:Deps){
  return async(request:Request,cardId:string):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    const method=request.method.toUpperCase();
    if(!isUuid(cardId)||!['PATCH','DELETE'].includes(method))return fail(isUuid(cardId)?405:404,isUuid(cardId)?'method_not_allowed':'not_found');
    const guard=await mutationGuard(input,request,method==='PATCH'?['workspace_id','front','back']:['workspace_id']);
    if('response' in guard)return guard.response;
    const {workspaceId,body,expected}=guard;
    if(!input.identity||!input.cards)return fail(503,'card_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(expected&&current.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const actor={learnerId:current.learnerId};
      if(method==='PATCH'){
        if(!isValidCardContent(body!.front)||!isValidCardContent(body!.back))return withCookie(fail(400,'invalid_card_request'));
        const baseVersionId=request.headers.get('if-match')??undefined;if(baseVersionId&&!isUuid(baseVersionId))return withCookie(fail(400,'invalid_card_request'));
        const card=await input.cards.update(actor,{workspaceId,cardId,front:(body!.front as string).trim(),back:(body!.back as string).trim(),baseVersionId});
        return withCookie(json({data:card,meta:meta(current,workspaceId)},200));
      }
      const result=await input.cards.remove(actor,{workspaceId,cardIds:[cardId]});
      return withCookie(json({data:result,meta:meta(current,workspaceId)},200));
    }catch(cause){return withCookie(mapError(cause));}
    function withCookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}

/** POST /api/v1/flashcards/batch：{action:'move'|'delete',card_ids,target_deck_id?}。 */
export function createFlashcardBatchHandler(input:Deps){
  return async(request:Request):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    if(request.method.toUpperCase()!=='POST')return fail(405,'method_not_allowed');
    const guard=await mutationGuard(input,request,['workspace_id','action','card_ids','target_deck_id']);
    if('response' in guard)return guard.response;
    const {workspaceId,body,expected}=guard;
    const action=body!.action,cardIds=body!.card_ids,targetDeckId=body!.target_deck_id;
    if(!['move','delete'].includes(action as string)||!Array.isArray(cardIds)||cardIds.length<1||cardIds.length>100
      ||!cardIds.every(isUuid)||new Set(cardIds as string[]).size!==cardIds.length
      ||(action==='move'&&!isUuid(targetDeckId)))return fail(400,'invalid_card_batch');
    if(!input.identity||!input.cards)return fail(503,'card_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(expected&&current.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const actor={learnerId:current.learnerId};
      const result=action==='move'
        ?await input.cards.move(actor,{workspaceId,cardIds:cardIds as string[],targetDeckId:targetDeckId as string})
        :await input.cards.remove(actor,{workspaceId,cardIds:cardIds as string[]});
      return withCookie(json({data:result,meta:meta(current,workspaceId)},200));
    }catch(cause){return withCookie(mapError(cause));}
    function withCookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}

/** POST /api/v1/flashcard-decks/[id]/import：{workspace_id,cards:[{front,back}]}（1-500 条）。 */
export function createFlashcardImportHandler(input:Deps){
  return async(request:Request,deckId:string):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    if(!isUuid(deckId))return fail(404,'not_found');
    if(request.method.toUpperCase()!=='POST')return fail(405,'method_not_allowed');
    const guard=await mutationGuard(input,request,['workspace_id','cards'],1048576);
    if('response' in guard)return guard.response;
    const {workspaceId,body,expected}=guard;
    const cards=body!.cards;
    if(!Array.isArray(cards)||cards.length<1||cards.length>500
      ||!cards.every(item=>isRecord(item)&&Object.keys(item).every(key=>['front','back'].includes(key))
        &&isValidCardContent(item.front)&&isValidCardContent(item.back)))return fail(400,'invalid_flashcard_import');
    if(!input.identity||!input.cards)return fail(503,'card_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(expected&&current.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const result=await input.cards.importCards({learnerId:current.learnerId},{workspaceId,deckId,
        items:cards.map(item=>({front:(item.front as string).trim(),back:(item.back as string).trim()}))});
      return withCookie(json({data:result,meta:meta(current,workspaceId)},200));
    }catch(cause){return withCookie(mapError(cause));}
    function withCookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}

async function mutationGuard(input:Deps,request:Request,allowedKeys:string[],bodyLimit=262144)
  :Promise<{response:Response}|{workspaceId:string;body:Record<string,unknown>;expected:string|null}>{
  let origin:string;try{origin=new URL(input.publicOrigin??'').origin;}catch{return {response:fail(503,'card_unavailable')};}
  if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return {response:fail(403,'origin_not_allowed')};
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return {response:fail(415,'invalid_card_request')};
  const expected=request.headers.get('x-sushua-learner-id');
  if(expected!==null&&!isUuid(expected))return {response:fail(400,'invalid_card_request')};
  let body:unknown;try{body=await readJsonBody(request,bodyLimit);}catch(cause){return {response:fail(cause instanceof Error&&cause.message==='too_large'?413:400,'invalid_card_request')};}
  if(!isRecord(body)||Object.keys(body).some(key=>!allowedKeys.includes(key))||!isUuid(body.workspace_id))return {response:fail(400,'invalid_card_request')};
  return {workspaceId:body.workspace_id,body,expected};
}
function mapError(cause:unknown):Response{
  const code=cause instanceof Error?cause.message:'';
  const known:Record<string,[number,string]>={flashcard_version_conflict:[409,'flashcard_version_conflict'],flashcard_not_found:[404,'not_found'],invalid_flashcard_request:[400,'invalid_card_request'],
    invalid_flashcard_import:[400,'invalid_flashcard_import'],invalid_flashcard_result:[503,'card_unavailable']};
  const [status,mapped]=known[code]??[503,'card_unavailable'];
  return fail(status,mapped);
}
function meta(current:CurrentIdentity,workspaceId:string){
  return {request_id:uuidv7(),schema_version:'sushua.api.v1',learner_id:current.learnerId,workspace_id:workspaceId};
}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){
  return json({error:{code,message:messages[code]??'暂时无法完成卡片操作，请重试。',retryable:status===503},request_id:uuidv7()},status);
}
