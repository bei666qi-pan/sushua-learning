import {v7 as uuidv7} from 'uuid';
import type {CurrentIdentity} from '../auth/current-identity';
import type {createManualFlashcardModule} from './card-create-module';

export function createManualFlashcardHandler(input:{enabled:boolean;publicOrigin?:string;identity?:{resolve(request:Request):Promise<CurrentIdentity>};cards?:ReturnType<typeof createManualFlashcardModule>}){
  return async(request:Request,deckId:string):Promise<Response>=>{
    if(!input.enabled)return fail(404,'not_found');
    let origin:string;try{origin=new URL(input.publicOrigin??'').origin;}catch{return fail(503,'card_unavailable');}
    if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return fail(403,'origin_not_allowed');
    if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return fail(415,'invalid_card_request');
    const key=request.headers.get('idempotency-key'),expected=request.headers.get('x-sushua-learner-id');
    if(!uuid(deckId)||!uuid(expected)||!key||key.trim()!==key||key.length>200)return fail(400,'invalid_card_request');
    let body:unknown;try{body=await readBody(request);}catch(cause){return fail(cause instanceof Error&&cause.message==='too_large'?413:400,'invalid_card_request');}
    if(!record(body)||Object.keys(body).some(key=>!['workspace_id','front','back'].includes(key))||!uuid(body.workspace_id)||!content(body.front)||!content(body.back))return fail(400,'invalid_card_request');
    if(!input.identity||!input.cards)return fail(503,'card_unavailable');
    let identity:CurrentIdentity|undefined;
    try{
      identity=await input.identity.resolve(request);
      if(identity.learnerId!==expected)return withCookie(fail(409,'learner_identity_changed'));
      const result=await input.cards.create({learnerId:identity.learnerId},{workspaceId:body.workspace_id,deckId,front:body.front,back:body.back,clientKey:key});
      return withCookie(json({data:result.card,meta:{schema_version:'sushua.api.v1',request_id:uuidv7(),learner_id:identity.learnerId,idempotent_replay:result.status==='replayed'}},result.status==='created'?201:200));
    }catch(cause){
      const known:Record<string,[number,string]>={flashcard_not_found:[404,'not_found'],flashcard_idempotency_conflict:[409,'idempotency_conflict'],invalid_flashcard_request:[400,'invalid_card_request']};
      const [status,code]=known[cause instanceof Error?cause.message:'']??[503,'card_unavailable'];return withCookie(fail(status,code));
    }
    function withCookie(response:Response){if(identity?.kind==='guest')response.headers.set('set-cookie',identity.setCookie);return response;}
  };
}
async function readBody(request:Request){
  if(!request.body)throw new Error('invalid');
  const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let bytes=0,text='';
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>262144){await reader.cancel();throw new Error('too_large');}text+=decoder.decode(part.value,{stream:true});}
    return JSON.parse(text+decoder.decode()) as unknown;
  }finally{reader.releaseLock();}
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function content(value:unknown):value is string{return typeof value==='string'&&value.trim().length>0&&[...value.trim()].length<=20000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);}
function json(value:unknown,status:number){return Response.json(value,{status,headers:{'cache-control':'private, no-store',vary:'Cookie'}});}
function fail(status:number,code:string){
  const messages:Record<string,string>={invalid_card_request:'请提供有效的卡组、问题和答案，每面不超过20000字。',not_found:'卡组不存在或当前身份没有编辑权限。',
    idempotency_conflict:'请求内容与原记录不同，请保留原请求后核对。',learner_identity_changed:'学习身份已变化，请重新打开页面。',
    card_unavailable:'暂时无法确认创建结果，请使用原请求重试。',origin_not_allowed:'请求来源不被允许。'};
  return json({error:{code,message:messages[code],retryable:status===503},request_id:uuidv7()},status);
}
