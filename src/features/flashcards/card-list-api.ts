import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createFlashcardListReader} from './card-list-module';
import {isCursor,isUuid} from './validation';

/** GET /api/v1/flashcard-decks/[id]/cards：卡组内卡片分页列表，支持 keyword 搜索。 */
export function createFlashcardListHandler(input:{enabled:boolean;identity?:{resolve(request:Request):Promise<CurrentIdentity>};cards?:ReturnType<typeof createFlashcardListReader>}){
  return async(request:Request,deckId:string):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    if(!isUuid(deckId))return fail(404,'not_found');
    if(request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
    const params=new URL(request.url).searchParams,seen=new Set<string>();
    for(const key of params.keys()){if(seen.has(key)||!['workspace_id','keyword','limit','cursor'].includes(key))return fail(400,'invalid_card_query');seen.add(key);}
    const workspaceId=params.get('workspace_id'),keyword=params.get('keyword')??'',rawLimit=params.get('limit'),cursor=params.get('cursor');
    const expected=request.headers.get('x-sushua-learner-id');
    const limit=rawLimit===null?20:Number(rawLimit);
    if(!isUuid(workspaceId)||(expected!==null&&!isUuid(expected))||[...keyword].length>200
      ||!Number.isSafeInteger(limit)||limit<1||limit>100||(rawLimit!==null&&!/^[1-9]\d{0,2}$/.test(rawLimit))
      ||(cursor!==null&&(!isCursor(cursor)||!expected)))return fail(400,'invalid_card_query');
    if(!input.identity||!input.cards)return fail(503,'cards_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(expected&&current.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const result=await input.cards.list({learnerId:current.learnerId},
        {workspaceId,deckId,limit,...(keyword?{keyword}:{}) ,...(cursor?{cursor}:{})});
      return withCookie(json({data:{items:result.items,...(result.nextCursor?{next_cursor:result.nextCursor}:{})},
        meta:{request_id:uuidv7(),schema_version:'sushua.api.v1',learner_id:current.learnerId,workspace_id:workspaceId,deck_id:deckId}},200));
    }catch(cause){
      const code=cause instanceof Error?cause.message:'';
      const known:Record<string,[number,string]>={flashcard_deck_not_found:[404,'not_found'],invalid_card_cursor:[400,'invalid_card_cursor'],
        invalid_card_query:[400,'invalid_card_query'],invalid_card_limit:[400,'invalid_card_query']};
      const [status,mapped]=known[code]??[503,'cards_unavailable'];
      return withCookie(fail(status,mapped));
    }
    function withCookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){
  const messages:Record<string,string>={not_found:'卡组不存在或当前身份没有访问权限。',invalid_card_query:'卡片查询参数无效。',
    invalid_card_cursor:'分页标记无效，请重新读取列表。',learner_identity_changed:'学习身份已变化，请重新读取页面。',
    cards_unavailable:'暂时无法读取卡片列表，请重试。',origin_not_allowed:'请求来源不被允许。'};
  return json({error:{code,message:messages[code]??'暂时无法读取卡片列表，请重试。',retryable:status===503},request_id:uuidv7()},status);
}
