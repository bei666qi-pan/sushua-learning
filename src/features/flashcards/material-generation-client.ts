import {localizedFetch as fetch} from '@/i18n/browser';
import {isGenerationDifficulty,type GenerationDifficulty} from '../generation/difficulty';
export async function requestMaterialFlashcards(input:{workspaceId:string;documentVersionId:string;deckId:string;learnerId:string;count:number;difficulty?:GenerationDifficulty;key:string;signal?:AbortSignal},fetcher:typeof fetch=fetch):Promise<string>{
 if(input.difficulty!==undefined&&!isGenerationDifficulty(input.difficulty))throw new Error('请选择有效的内容难度');
 if(![input.workspaceId,input.documentVersionId,input.deckId,input.learnerId].every(uuid)||!Number.isInteger(input.count)||input.count<1||input.count>50||!input.key.trim()||input.key.length>200)throw new Error('请提供有效的资料、卡组和卡片数量。');
 const response=await fetcher(`/api/v1/flashcard-decks/${input.deckId}/generate`,{method:'POST',credentials:'same-origin',signal:input.signal,
  headers:{'content-type':'application/json','idempotency-key':input.key,'x-sushua-learner-id':input.learnerId},body:JSON.stringify({workspace_id:input.workspaceId,document_version_id:input.documentVersionId,requested_count:input.count,...(input.difficulty===undefined?{}:{difficulty:input.difficulty}),budget:{}})});
 if(response.status!==202)throw new Error(response.status===409?'学习身份或请求已变化，请核对后重试。':response.status===422?'资料不足，暂时无法生成闪卡。':'暂未确认任务投递，请保留当前请求并重试。');
 const body=await response.json();
 if(body?.meta?.schema_version!=='sushua.api.v1'||typeof body.meta.idempotent_replay!=='boolean'||!uuid(body?.data?.job_id)||body.data.resource_id!==input.deckId)throw new Error('任务回执不完整，请使用原请求重试。');
 return body.data.job_id;
}
function uuid(v:unknown):v is string{return typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);}
