import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createFlashcardDeckReader} from './deck-read-module';
export function createFlashcardDeckListHandler(input:{enabled:boolean;identity?:{resolve(request:Request):Promise<CurrentIdentity>};decks?:ReturnType<typeof createFlashcardDeckReader>}){
  return async(request:Request):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    const params=new URL(request.url).searchParams,seen=new Set<string>();
    for(const key of params.keys()){if(seen.has(key)||!['workspace_id','keyword','sort','limit','cursor'].includes(key))return fail(400,'invalid_deck_query');seen.add(key);}
    const workspaceId=params.get('workspace_id'),rawLimit=params.get('limit'),cursor=params.get('cursor'),expected=request.headers.get('x-sushua-learner-id');
    const keyword=params.get('keyword')??'',sort=params.get('sort')??'created_desc';
    const explicitSort=params.get('sort');
    const limit=rawLimit===null?20:Number(rawLimit);
    if(!uuid(workspaceId)||(expected!==null&&!uuid(expected))||!Number.isSafeInteger(limit)||limit<1||limit>100
      ||(rawLimit!==null&&!/^[1-9]\d{0,2}$/.test(rawLimit))||(cursor!==null&&(!cursor||cursor.length>2048||!expected))
      ||[...keyword].length>200||!['created_desc','created_asc'].includes(sort))return fail(400,'invalid_deck_query');
    if(!input.identity||!input.decks)return fail(503,'deck_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(expected&&current.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const result=await input.decks.list({learnerId:current.learnerId},{workspaceId,limit,
        ...(keyword?{keyword}:{}),...(explicitSort?{sort:sort as 'created_desc'|'created_asc'}:{}),...(cursor?{cursor}:{})});
      return withCookie(json({data:{items:result.items,...(result.nextCursor?{next_cursor:result.nextCursor}:{})},
        meta:{request_id:uuidv7(),schema_version:'sushua.api.v1',learner_id:current.learnerId,workspace_id:workspaceId}},200));
    }catch(cause){
      const code=cause instanceof Error?cause.message:'';
      return withCookie(code==='flashcard_deck_not_found'?fail(404,'not_found'):code==='invalid_deck_cursor'?fail(400,code):fail(503,'deck_unavailable'));
    }
    function withCookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){return json({error:{code,message:code==='learner_identity_changed'?'学习身份已变化，请重新读取。':'卡组列表暂时无法读取，请检查访问权限或重试。',retryable:status===503},request_id:uuidv7()},status);}
