import {localizedFetch as fetch} from '@/i18n/browser';
export type CardCreateRequest={workspaceId:string;deckId:string;learnerId:string;clientKey:string;front:string;back:string;signal?:AbortSignal};
export type CreatedManualCard={id:string;workspaceId:string;deckId:string;versionId:string;version:1;type:'basic';origin:'user';status:'ready';front:string;back:string;createdAt:string};
export function normalizeCardCreation(input:CardCreateRequest){
  if(!input||![input.workspaceId,input.deckId,input.learnerId].every(uuid)||!content(input.front)||!content(input.back)
    ||typeof input.clientKey!=='string'||!input.clientKey.trim()||input.clientKey.trim()!==input.clientKey||input.clientKey.length>200)throw new Error('invalid_card_request');
  return {workspaceId:input.workspaceId,deckId:input.deckId,learnerId:input.learnerId,clientKey:input.clientKey,front:input.front.trim(),back:input.back.trim()};
}
export async function createManualCard(input:CardCreateRequest,fetcher:typeof fetch=fetch):Promise<{card:CreatedManualCard;replayed:boolean}>{
  input.signal?.throwIfAborted();const request=normalizeCardCreation(input);
  let response:Response,body:unknown;
  try{
    response=await fetcher(`/api/v1/flashcard-decks/${request.deckId}/cards`,{method:'POST',credentials:'same-origin',cache:'no-store',signal:input.signal,
      headers:{'content-type':'application/json','idempotency-key':request.clientKey,'x-sushua-learner-id':request.learnerId},
      body:JSON.stringify({workspace_id:request.workspaceId,front:request.front,back:request.back})});
    body=await response.json();
  }catch{input.signal?.throwIfAborted();throw new Error('card_unavailable');}
  input.signal?.throwIfAborted();
  if(response.status!==200&&response.status!==201){
    const allowed:Record<number,string[]>={400:['invalid_card_request'],403:['origin_not_allowed'],404:['not_found'],409:['idempotency_conflict','learner_identity_changed']};
    const code=record(body)&&record(body.error)?body.error.code:undefined;
    throw new Error(typeof code==='string'&&allowed[response.status]?.includes(code)?code:'card_unavailable');
  }
  if(!record(body)||!record(body.meta)||body.meta.schema_version!=='sushua.api.v1'||!uuid(body.meta.request_id)||body.meta.learner_id!==request.learnerId
    ||body.meta.idempotent_replay!==(response.status===200)||!record(body.data))throw new Error('invalid_card_acknowledgement');
  const card=body.data;
  if(!uuid(card.id)||!uuid(card.versionId)||card.workspaceId!==request.workspaceId||card.deckId!==request.deckId||card.front!==request.front||card.back!==request.back
    ||card.type!=='basic'||card.origin!=='user'||card.status!=='ready'||card.version!==1||typeof card.createdAt!=='string'||!Number.isFinite(Date.parse(card.createdAt))
    ||new Date(card.createdAt).toISOString()!==card.createdAt)throw new Error('invalid_card_acknowledgement');
  return {card:{id:card.id,versionId:card.versionId,workspaceId:request.workspaceId,deckId:request.deckId,front:request.front,back:request.back,
    type:'basic',origin:'user',status:'ready',version:1,createdAt:card.createdAt},replayed:body.meta.idempotent_replay};
}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function content(value:unknown):value is string{return typeof value==='string'&&value.trim().length>0&&[...value.trim()].length<=20000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);}
