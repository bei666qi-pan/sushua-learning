import {localizedFetch as fetch} from '@/i18n/browser';
import type {FlashcardDeckSummary} from './deck-read-module';
import type {FlashcardDeckDetail} from './deck-manage-module';
import type {FlashcardListItem} from './card-list-module';
import {apiEnvelope,isCursor,isRecord,isUuid,isValidCardContent,isValidDeckTitle} from './validation';

type Fetcher=typeof fetch;
type Base={workspaceId:string;learnerId:string;signal?:AbortSignal};

/* ---------- 卡组 ---------- */

export async function readDeckDetail(input:Base&{deckId:string},fetcher:Fetcher=fetch):Promise<FlashcardDeckDetail>{
  if(!validBase(input)||!isUuid(input.deckId))throw new Error('invalid_deck_query');
  const {body,status}=await call(`/api/v1/flashcard-decks/${input.deckId}?workspace_id=${input.workspaceId}`,{signal:input.signal,headers:headers(input)},fetcher);
  if(status!==200||!apiEnvelope(body)||!isRecord(body.data)||body.meta.learner_id!==input.learnerId)throw new Error('invalid_deck_detail');
  const d=body.data;
  if(!isUuid(d.id)||d.id!==input.deckId||!isValidDeckTitle(d.title)||typeof d.createdAt!=='string'||!Number.isFinite(Date.parse(d.createdAt))
    ||!count(d.cardCount)||!count(d.dueCount)||!count(d.newCount))throw new Error('invalid_deck_detail');
  return {id:d.id,workspaceId:input.workspaceId,title:d.title,createdAt:d.createdAt,cardCount:d.cardCount,dueCount:d.dueCount,newCount:d.newCount};
}

export async function renameDeck(input:Base&{deckId:string;title:string},fetcher:Fetcher=fetch):Promise<FlashcardDeckSummary>{
  const title=typeof input.title==='string'?input.title.trim():'';
  if(!validBase(input)||!isUuid(input.deckId)||!isValidDeckTitle(title))throw new Error('invalid_deck_request');
  const {body,status}=await call(`/api/v1/flashcard-decks/${input.deckId}`,{method:'PATCH',signal:input.signal,
    headers:{...headers(input),'content-type':'application/json'},body:JSON.stringify({workspace_id:input.workspaceId,title})},fetcher);
  if(status!==200||!apiEnvelope(body)||!isRecord(body.data)||body.meta.learner_id!==input.learnerId)throw new Error('invalid_deck_acknowledgement');
  const d=body.data;
  if(!isUuid(d.id)||d.id!==input.deckId||d.title!==title||typeof d.createdAt!=='string')throw new Error('invalid_deck_acknowledgement');
  return {id:d.id,workspaceId:input.workspaceId,title,createdAt:d.createdAt};
}

export async function deleteDeck(input:Base&{deckId:string},fetcher:Fetcher=fetch):Promise<{deletedCards:number}>{
  if(!validBase(input)||!isUuid(input.deckId))throw new Error('invalid_deck_request');
  const {body,status}=await call(`/api/v1/flashcard-decks/${input.deckId}`,{method:'DELETE',signal:input.signal,
    headers:{...headers(input),'content-type':'application/json'},body:JSON.stringify({workspace_id:input.workspaceId})},fetcher);
  if(status!==200||!apiEnvelope(body)||!isRecord(body.data)||body.data.id!==input.deckId||!count(body.data.deletedCards))throw new Error('invalid_deck_acknowledgement');
  return {deletedCards:body.data.deletedCards};
}

/* ---------- 卡片列表 ---------- */

export async function readDeckCards(input:Base&{deckId:string;keyword?:string;cursor?:string;limit?:number},fetcher:Fetcher=fetch)
  :Promise<{items:FlashcardListItem[];nextCursor?:string}>{
  const keyword=input.keyword??'',limit=input.limit??20;
  if(!validBase(input)||!isUuid(input.deckId)||[...keyword].length>200||!Number.isSafeInteger(limit)||limit<1||limit>100
    ||(input.cursor!==undefined&&!isCursor(input.cursor)))throw new Error('invalid_card_query');
  const params=new URLSearchParams({workspace_id:input.workspaceId,limit:String(limit)});
  if(keyword)params.set('keyword',keyword);if(input.cursor)params.set('cursor',input.cursor);
  const {body,status}=await call(`/api/v1/flashcard-decks/${input.deckId}/cards?${params}`,{signal:input.signal,headers:headers(input)},fetcher);
  if(status!==200||!apiEnvelope(body)||!isRecord(body.data)||!Array.isArray(body.data.items)||body.data.items.length>limit
    ||body.meta.learner_id!==input.learnerId||body.meta.deck_id!==input.deckId
    ||(body.data.next_cursor!==undefined&&!isCursor(body.data.next_cursor)))throw new Error('invalid_card_list');
  const items=body.data.items.map(item=>parseCard(item,input));
  if(new Set(items.map(item=>item.id)).size!==items.length)throw new Error('invalid_card_list');
  return {items,...(body.data.next_cursor?{nextCursor:body.data.next_cursor as string}:{})};
}

/* ---------- 卡片操作 ---------- */

export async function updateCard(input:Base&{cardId:string;front:string;back:string;baseVersionId?:string},fetcher:Fetcher=fetch):Promise<FlashcardListItem>{
  const front=typeof input.front==='string'?input.front.trim():'',back=typeof input.back==='string'?input.back.trim():'';
  if(!validBase(input)||!isUuid(input.cardId)||!isValidCardContent(front)||!isValidCardContent(back))throw new Error('invalid_card_request');
  const {body,status}=await call(`/api/v1/flashcards/${input.cardId}`,{method:'PATCH',signal:input.signal,
    headers:{...headers(input),'content-type':'application/json',...(input.baseVersionId?{'if-match':input.baseVersionId}:{})},body:JSON.stringify({workspace_id:input.workspaceId,front,back})},fetcher);
  if(status!==200||!apiEnvelope(body)||!isRecord(body.data)||body.meta.learner_id!==input.learnerId)throw new Error('invalid_card_acknowledgement');
  const d=body.data;
  if(!isUuid(d.id)||d.id!==input.cardId||d.front!==front||d.back!==back||!isUuid(d.versionId)||!count(d.version))throw new Error('invalid_card_acknowledgement');
  return {...parseCard({...d,due:null,state:0},input),version:d.version};
}

export async function deleteCards(input:Base&{cardIds:string[]},fetcher:Fetcher=fetch):Promise<{affected:number}>{
  return batch(input,'delete',undefined,fetcher);
}

export async function moveCards(input:Base&{cardIds:string[];targetDeckId:string},fetcher:Fetcher=fetch):Promise<{affected:number}>{
  if(!isUuid(input.targetDeckId))throw new Error('invalid_card_batch');
  return batch(input,'move',input.targetDeckId,fetcher);
}

export async function importCards(input:Base&{deckId:string;cards:Array<{front:string;back:string}>},fetcher:Fetcher=fetch)
  :Promise<{created:number;skipped:number}>{
  if(!validBase(input)||!isUuid(input.deckId)||!Array.isArray(input.cards)||input.cards.length<1||input.cards.length>500
    ||!input.cards.every(card=>isValidCardContent(card?.front)&&isValidCardContent(card?.back)))throw new Error('invalid_flashcard_import');
  const {body,status}=await call(`/api/v1/flashcard-decks/${input.deckId}/import`,{method:'POST',signal:input.signal,
    headers:{...headers(input),'content-type':'application/json'},
    body:JSON.stringify({workspace_id:input.workspaceId,cards:input.cards.map(card=>({front:card.front.trim(),back:card.back.trim()}))})},fetcher);
  if(status!==200||!apiEnvelope(body)||!isRecord(body.data)||!count(body.data.created)||!count(body.data.skipped))throw new Error('invalid_import_acknowledgement');
  return {created:body.data.created,skipped:body.data.skipped};
}

/** 导出 CSV：返回 Blob（浏览器触发下载由调用方处理）。 */
export async function exportDeck(input:Base&{deckId:string},fetcher:Fetcher=fetch):Promise<Blob>{
  if(!validBase(input)||!isUuid(input.deckId))throw new Error('invalid_deck_query');
  input.signal?.throwIfAborted();
  let response:Response;
  try{
    response=await fetcher(`/api/v1/flashcard-decks/${input.deckId}/export?workspace_id=${input.workspaceId}`,
      {signal:input.signal,credentials:'same-origin',cache:'no-store',headers:headers(input)});
  }catch{input.signal?.throwIfAborted();throw new Error('deck_unavailable');}
  input.signal?.throwIfAborted();
  if(response.status!==200)throw new Error(mapError(response.status,await response.json().catch(()=>undefined)));
  return response.blob();
}

/* ---------- 内部 ---------- */

async function batch(input:Base&{cardIds:string[]},action:'move'|'delete',targetDeckId:string|undefined,fetcher:Fetcher):Promise<{affected:number}>{
  if(!validBase(input)||!Array.isArray(input.cardIds)||input.cardIds.length<1||input.cardIds.length>100
    ||!input.cardIds.every(isUuid)||new Set(input.cardIds).size!==input.cardIds.length)throw new Error('invalid_card_batch');
  const {body,status}=await call('/api/v1/flashcards/batch',{method:'POST',signal:input.signal,
    headers:{...headers(input),'content-type':'application/json'},
    body:JSON.stringify({workspace_id:input.workspaceId,action,card_ids:input.cardIds,...(targetDeckId?{target_deck_id:targetDeckId}:{})})},fetcher);
  if(status!==200||!apiEnvelope(body)||!isRecord(body.data)||!count(body.data.affected))throw new Error('invalid_card_acknowledgement');
  return {affected:body.data.affected};
}

function parseCard(value:unknown,input:Base&{deckId?:string}):FlashcardListItem{
  if(!isRecord(value)||!isUuid(value.id)||!isUuid(value.versionId)||value.workspaceId!==input.workspaceId
    ||(input.deckId!==undefined&&value.deckId!==input.deckId)||!isUuid(value.deckId)
    ||typeof value.front!=='string'||typeof value.back!=='string'||!count(value.version)
    ||typeof value.type!=='string'||typeof value.origin!=='string'||typeof value.status!=='string'
    ||typeof value.createdAt!=='string'||!Number.isFinite(Date.parse(value.createdAt))
    ||(value.due!==null&&(typeof value.due!=='string'||!Number.isFinite(Date.parse(value.due))))
    ||!count(value.state))throw new Error('invalid_card_list');
  return {id:value.id,workspaceId:input.workspaceId,deckId:value.deckId,versionId:value.versionId,version:value.version,
    type:value.type,origin:value.origin,status:value.status,front:value.front,back:value.back,createdAt:value.createdAt,
    due:value.due as string|null,state:value.state};
}

async function call(url:string,init:RequestInit,fetcher:Fetcher):Promise<{body:Record<string,unknown>|Record<string,never>;status:number}>{
  init.signal?.throwIfAborted();let response:Response,body:unknown;
  try{response=await fetcher(url,{...init,credentials:'same-origin',cache:'no-store'});body=await response.json();}
  catch{init.signal?.throwIfAborted();throw new Error('deck_unavailable');}
  init.signal?.throwIfAborted();
  if(![200,201].includes(response.status))throw new Error(mapError(response.status,body));
  return {body:body as Record<string,unknown>,status:response.status};
}

function mapError(status:number,body:unknown):string{
  const code=isRecord(body)&&isRecord(body.error)?body.error.code:undefined;
  const allowed:Record<number,string[]>={503:['cards_unavailable','deck_unavailable'],400:['invalid_deck_request','invalid_deck_query','invalid_deck_cursor','invalid_card_request','invalid_card_query','invalid_card_cursor','invalid_card_batch','invalid_flashcard_import','export_too_large'],
    403:['origin_not_allowed'],404:['not_found'],405:['method_not_allowed'],409:['deck_title_conflict','learner_identity_changed'],413:['invalid_card_request'],415:['invalid_card_request','invalid_deck_request']};
  return typeof code==='string'&&allowed[status]?.includes(code)?code:'deck_unavailable';
}

function validBase(input:Base):boolean{return isUuid(input.workspaceId)&&isUuid(input.learnerId);}
function headers(input:Base){return {'x-sushua-learner-id':input.learnerId};}
function count(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;}
