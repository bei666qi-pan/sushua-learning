import {localizedFetch as fetch} from '@/i18n/browser';
import type {FlashcardVersionView} from './card-version-reader';
export type CardReview=FlashcardVersionView & {learnerId:string};
export async function readCardReview(input:{workspaceId:string;versionId:string;signal?:AbortSignal},fetcher:typeof fetch=fetch):Promise<CardReview>{
 if(!uuid(input.workspaceId)||!uuid(input.versionId))throw new Error('卡片地址无效。');
 const response=await fetcher(`/api/v1/flashcard-versions/${input.versionId}?workspace_id=${input.workspaceId}`,{credentials:'same-origin',cache:'no-store',signal:input.signal});
 if(!response.ok)throw new Error(response.status===404?'卡片不存在或没有访问权限。':'暂时无法读取卡片，请重试。');
 const body=await response.json(),data=body?.data;
 if(body?.meta?.schema_version!=='sushua.api.v1'||!uuid(body?.meta?.learner_id)||!data||data.versionId!==input.versionId||data.workspaceId!==input.workspaceId
  ||!uuid(data.cardId)||!uuid(data.deckId)||typeof data.front!=='string'||typeof data.back!=='string'||!['ai','user'].includes(data.origin)
  ||!['draft','ready','suspended'].includes(data.status)||typeof data.canConfirm!=='boolean'||!Array.isArray(data.sources)
  ||data.sources.some((s:FlashcardVersionView['sources'][number])=>!s||!uuid(s.blockId)||!uuid(s.documentVersionId)||typeof s.quote!=='string'||!Number.isInteger(s.pageNumber)||s.pageNumber<1||typeof s.available!=='boolean'))throw new Error('卡片数据不完整，请重新读取。');
 return {...data,learnerId:body.meta.learner_id};
}
function uuid(v:unknown):v is string{return typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);}

/** Publishing generated content is not an attestation that a human reviewed it. */
export async function activateGeneratedCard(card:CardReview,fetcher:typeof fetch=fetch){
 const response=await fetcher(`/api/v1/flashcards/${card.cardId}/confirm`,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','if-match':card.versionId,'x-sushua-learner-id':card.learnerId},body:JSON.stringify({workspace_id:card.workspaceId,intent:'use_generated'})});
 if(!response.ok)throw Error('闪卡暂未就绪，请重试。');
 const body=await response.json();if(body?.meta?.schema_version!=='sushua.api.v1'||body.meta.learner_id!==card.learnerId||body?.data?.cardId!==card.cardId||body.data.versionId!==card.versionId||body.data.status!=='ready')throw Error('闪卡状态已变化，请重新读取。');
}
