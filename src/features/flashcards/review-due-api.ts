import {parseReviewScope,reviewScopeKeys} from '../courses/review-scope';
import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createReviewDueModule} from './review-due-module';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function createReviewDueHandler(input:{enabled:boolean;now?:()=>Date;identity?:{resolve(request:Request):Promise<CurrentIdentity>};reviews?:ReturnType<typeof createReviewDueModule>}){
  return async(request:Request):Promise<Response>=>{
    if(!input.enabled)return error(404,'not_found',false);
    if(request.headers.get('sec-fetch-site')==='cross-site')return error(403,'origin_not_allowed',false);
    const params=new URL(request.url).searchParams,allowed=[...reviewScopeKeys,'workspace_id','deck_id','flashcard_id','queue','as_of','limit','cursor'];
    if([...params.keys()].some(key=>!allowed.includes(key)||params.getAll(key).length!==1))return error(400,'invalid_review_query',false);
    let scope;try{scope=parseReviewScope(params);}catch{return error(400,'invalid_review_query',false);}
    const flashcardId=params.get('flashcard_id');
    const workspaceId=params.get('workspace_id'),deckId=params.get('deck_id'),queue=params.get('queue')??'due',limitText=params.get('limit')??'20';
    const now=(input.now??(()=>new Date()))(),asOf=params.get('as_of')??now.toISOString(),cursor=params.get('cursor');
    if(scope&&scope.courseId!==workspaceId||flashcardId!==null&&(!uuid.test(flashcardId)||cursor!==null)||!workspaceId||!uuid.test(workspaceId)||(deckId!==null&&!uuid.test(deckId))||!['due','new'].includes(queue)
      ||!/^\d{1,3}$/.test(limitText)||Number(limitText)<1||Number(limitText)>100
      ||!Number.isFinite(Date.parse(asOf))||new Date(asOf).toISOString()!==asOf||Date.parse(asOf)>now.getTime()
      ||(cursor!==null&&(!params.has('as_of')||!cursor.length||cursor.length>2048)))return error(400,'invalid_review_query',false);
    const expected=request.headers.get('x-sushua-learner-id');if(expected!==null&&!uuid.test(expected))return error(400,'expected_learner_required',false);
    if(!input.identity||!input.reviews)return error(503,'reviews_unavailable',true);
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(expected!==null&&current.learnerId!==expected)return cookie(error(409,'learner_identity_changed',false));
      const result=await input.reviews.list({learnerId:current.learnerId},{workspaceId,...(scope?{scope}:{}),queue:queue as 'due'|'new',asOf,limit:Number(limitText),
        ...(flashcardId===null?{}:{flashcardId}),...(deckId===null?{}:{deckId}),...(cursor===null?{}:{cursor})});
      return cookie(response({data:{items:result.items,...(result.nextCursor?{next_cursor:result.nextCursor}:{})},
        meta:{request_id:uuidv7(),schema_version:'sushua.api.v1',learner_id:current.learnerId,workspace_id:workspaceId,queue,as_of:result.asOf,...(scope?{review_scope:result.scope,workspace_ids:result.workspaceIds,return_href:result.returnHref}:{})}},200));
    }catch(caught){
      const code=caught instanceof Error?caught.message:'';
      if(code==='review_workspace_not_found'||code==='review_scope_not_found')return cookie(error(404,'not_found',false));
      if(['invalid_review_cursor','invalid_review_query','invalid_review_limit'].includes(code))return cookie(error(400,code,false));
      return cookie(error(503,'reviews_unavailable',true));
    }
    function cookie(value:Response){if(current?.kind==='guest')value.headers.set('set-cookie',current.setCookie);return value;}
  };
}
function response(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function error(status:number,code:string,retryable:boolean){return response({error:{code,
  message:status===503?'暂时无法读取复习列表，请稍后重试。':code==='learner_identity_changed'?'学习身份已变化，请重新读取页面。':'无法读取这组复习卡片，请检查访问权限或重新加载列表。',retryable},request_id:uuidv7()},status);}
