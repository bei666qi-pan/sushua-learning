import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createFlashcardDeckModule} from './deck-create-module';
import {CommittedDeckTitleConflict} from './deck-create-module';

export function createFlashcardDeckHandler(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};decks?:ReturnType<typeof createFlashcardDeckModule>}){
  return async(request:Request):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    let origin:string;try{origin=new URL(input.publicOrigin??request.url).origin;}catch{return fail(503,'deck_unavailable');}
    if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
    const key=request.headers.get('idempotency-key'),expected=request.headers.get('x-sushua-learner-id');
    if(!key||key.trim()!==key||key.length>200||!uuid(expected))return fail(400,'invalid_deck_request');
    let value:unknown;
    try{value=await readBody(request);}catch(cause){return fail(cause instanceof Error&&cause.message==='too_large'?413:400,'invalid_deck_request');}
    if(!value||typeof value!=='object'||Array.isArray(value))return fail(400,'invalid_deck_request');
    const body=value as Record<string,unknown>;
    if(Object.keys(body).some(key=>!['workspace_id','title'].includes(key))||!uuid(body.workspace_id)||typeof body.title!=='string'
      ||!body.title.trim()||[...body.title.trim()].length>200||/[\u0000-\u001f\u007f]/.test(body.title))return fail(400,'invalid_deck_request');
    if(!input.identity||!input.decks)return fail(503,'deck_unavailable');
    let current:CurrentIdentity|undefined;
    try{
      current=await input.identity.resolve(request);
      if(current.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const result=await input.decks.create({learnerId:current.learnerId},{workspaceId:body.workspace_id,title:body.title,clientKey:key});
      return withCookie(json({data:result.deck,meta:{request_id:uuidv7(),schema_version:'sushua.api.v1',learner_id:current.learnerId,idempotent_replay:result.status==='replayed'}},result.status==='created'?201:200));
    }catch(cause){
      if(cause instanceof CommittedDeckTitleConflict&&current){
        return withCookie(fail(409,'deck_title_conflict',{schema_version:'sushua.deck-rejection.v1',workspace_id:body.workspace_id,
          learner_id:current.learnerId,client_key:key,title:body.title.trim()}));
      }
      const code=cause instanceof Error?cause.message:'';
      const known:Record<string,[number,string]>={flashcard_deck_not_found:[404,'not_found'],flashcard_deck_title_conflict:[409,'deck_title_conflict'],
        flashcard_deck_idempotency_conflict:[409,'idempotency_conflict'],invalid_flashcard_deck_request:[400,'invalid_deck_request']};
      const [status,name]=known[code]??[503,'deck_unavailable'];return withCookie(fail(status,name));
    }
    function withCookie(response:Response){if(current?.kind==='guest')response.headers.set('set-cookie',current.setCookie);return response;}
  };
}
async function readBody(request:Request):Promise<unknown>{
  if(!request.body)throw new Error('invalid');
  const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let bytes=0,text='';
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>8192){await reader.cancel();throw new Error('too_large');}text+=decoder.decode(part.value,{stream:true});}
    return JSON.parse(text+decoder.decode());
  }finally{reader.releaseLock();}
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string,details?:Record<string,unknown>){
  const messages:Record<string,string>={deck_title_conflict:'已有同名卡组，请选择其他名称。',idempotency_conflict:'请求内容与原记录不同，请先核对。',
    learner_identity_changed:'学习身份已变化，请重新读取页面。',deck_unavailable:'暂时无法确认创建结果，请保留原请求后重试。'};
  return json({error:{code,message:messages[code]??'无法创建卡组，请检查参数或访问权限。',retryable:status===503,...(details?{details}:{})},request_id:uuidv7()},status);
}
