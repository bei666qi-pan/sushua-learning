import {localizedFetch as fetch} from '@/i18n/browser';
import type {FlashcardDeckSummary} from './deck-read-module';
export type DeckCreateRequest={workspaceId:string;learnerId:string;title:string;clientKey:string;signal?:AbortSignal};
export class VerifiedDeckTitleConflict extends Error {
  constructor(){super('deck_title_conflict');}
}
export async function readDecks(input:{workspaceId:string;learnerId?:string;keyword?:string;sort?:'created_desc'|'created_asc';cursor?:string;limit?:number;signal?:AbortSignal},fetcher:typeof fetch=fetch){
  const limit=input.limit??20,keyword=input.keyword??'',sort=input.sort??'created_desc';
  if(!uuid(input.workspaceId)||(input.learnerId!==undefined&&!uuid(input.learnerId))||!Number.isSafeInteger(limit)||limit<1||limit>100
    ||[...keyword].length>200||!['created_desc','created_asc'].includes(sort)
    ||(input.cursor!==undefined&&(!cursor(input.cursor)||!input.learnerId)))throw new Error('invalid_deck_query');
  const params=new URLSearchParams({workspace_id:input.workspaceId,limit:String(limit),sort});
  if(keyword)params.set('keyword',keyword);if(input.cursor)params.set('cursor',input.cursor);
  const {body,status}=await request('/api/v1/flashcard-decks?'+params,{signal:input.signal,headers:input.learnerId?{'x-sushua-learner-id':input.learnerId}:{}},fetcher);
  if(status!==200||!envelope(body)||!record(body.data)||!Array.isArray(body.data.items)||body.data.items.length>limit
    ||body.meta.workspace_id!==input.workspaceId||!uuid(body.meta.learner_id)||(input.learnerId!==undefined&&body.meta.learner_id!==input.learnerId)
    ||(body.data.next_cursor!==undefined&&!cursor(body.data.next_cursor)))throw new Error('invalid_deck_list');
  const items=body.data.items.map(value=>deck(value,input.workspaceId,'invalid_deck_list'));
  if(new Set(items.map(item=>item.id)).size!==items.length)throw new Error('invalid_deck_list');
  return {learnerId:body.meta.learner_id,items,...(body.data.next_cursor?{nextCursor:body.data.next_cursor as string}:{})};
}
export async function createDeck(input:DeckCreateRequest,fetcher:typeof fetch=fetch){
  const title=typeof input.title==='string'?input.title.trim():'';
  if(!uuid(input.workspaceId)||!uuid(input.learnerId)||!validTitle(title)||typeof input.clientKey!=='string'||!input.clientKey.trim()
    ||input.clientKey.trim()!==input.clientKey||input.clientKey.length>200)throw new Error('invalid_deck_request');
  const {body,status}=await request('/api/v1/flashcard-decks',{method:'POST',signal:input.signal,
    headers:{'content-type':'application/json','idempotency-key':input.clientKey,'x-sushua-learner-id':input.learnerId},
    body:JSON.stringify({workspace_id:input.workspaceId,title})},fetcher,true);
  if(status===409){
    const details=record(body)&&record(body.error)?body.error.details:undefined;
    if(record(body)&&uuid(body.request_id)&&record(details)&&details.schema_version==='sushua.deck-rejection.v1'
      &&details.workspace_id===input.workspaceId&&details.learner_id===input.learnerId&&details.client_key===input.clientKey&&details.title===title){
      throw new VerifiedDeckTitleConflict();
    }
    throw new Error('deck_title_conflict');
  }
  if(!envelope(body)||body.meta.learner_id!==input.learnerId||typeof body.meta.idempotent_replay!=='boolean'
    ||(status===201?body.meta.idempotent_replay!==false:status!==200||body.meta.idempotent_replay!==true))throw new Error('invalid_deck_acknowledgement');
  const result=deck(body.data,input.workspaceId,'invalid_deck_acknowledgement');
  if(result.title!==title)throw new Error('invalid_deck_acknowledgement');
  return {deck:result,replayed:body.meta.idempotent_replay};
}
async function request(url:string,init:RequestInit,fetcher:typeof fetch,allowTitleConflict=false):Promise<{body:unknown;status:number}>{
  init.signal?.throwIfAborted();let response:Response,body:unknown;
  try{response=await fetcher(url,{...init,credentials:'same-origin',cache:'no-store'});body=await response.json();}
  catch{init.signal?.throwIfAborted();throw new Error('deck_unavailable');}
  init.signal?.throwIfAborted();
  if(![200,201].includes(response.status)){
    const allowed:Record<number,string[]>={400:['invalid_deck_request','invalid_deck_query','invalid_deck_cursor'],403:['origin_not_allowed'],404:['not_found'],409:['deck_title_conflict','idempotency_conflict','learner_identity_changed']};
    const code=record(body)&&record(body.error)?body.error.code:undefined;
    if(allowTitleConflict&&response.status===409&&code==='deck_title_conflict')return {body,status:409};
    throw new Error(typeof code==='string'&&allowed[response.status]?.includes(code)?code:'deck_unavailable');
  }
  return {body,status:response.status};
}
function deck(value:unknown,workspaceId:string,error:string):FlashcardDeckSummary{
  if(!record(value)||!uuid(value.id)||value.workspaceId!==workspaceId||!validTitle(value.title)||typeof value.createdAt!=='string'
    ||!Number.isFinite(Date.parse(value.createdAt))||new Date(value.createdAt).toISOString()!==value.createdAt)throw new Error(error);
  const summary:FlashcardDeckSummary={id:value.id,workspaceId,title:value.title,createdAt:value.createdAt};
  // 列表升级后服务端会带统计字段；缺省（旧响应/异常）时保持缺省而不是误判为 0
  if(value.cardCount!==undefined||value.dueCount!==undefined){
    if(!count(value.cardCount)||!count(value.dueCount))throw new Error(error);
    summary.cardCount=value.cardCount;summary.dueCount=value.dueCount;
  }
  if(value.newCount!==undefined){if(!count(value.newCount))throw new Error(error);summary.newCount=value.newCount;}
  return summary;
}
function count(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function envelope(value:unknown):value is {data:unknown;meta:Record<string,unknown>}{return record(value)&&record(value.meta)&&value.meta.schema_version==='sushua.api.v1'&&uuid(value.meta.request_id);}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);}
function validTitle(value:unknown):value is string{return typeof value==='string'&&value.trim()===value&&value.length>0&&[...value].length<=200&&!/[\u0000-\u001f\u007f]/.test(value);}
function cursor(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=2048&&/^[A-Za-z0-9_-]+$/.test(value);}
