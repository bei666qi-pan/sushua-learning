import {localizedFetch as fetch} from '@/i18n/browser';
type ConfirmationInput={questionId:string;questionVersionId:string;idempotencyKey:string;reviewed:boolean;signal?:AbortSignal};

/** Caller retains the key until a matching acknowledgement is received. */
export async function confirmQuestion(input:ConfirmationInput,fetcher:typeof fetch=fetch) {
  if(input.reviewed!==true) throw new Error('explicit_review_required');
  if(!uuid(input.questionId)||!uuid(input.questionVersionId)||!input.idempotencyKey?.trim()||input.idempotencyKey.length>200) throw new Error('invalid_confirmation_request');
  input.signal?.throwIfAborted();
  const response=await fetcher(`/api/v1/questions/${input.questionId}/confirm`,{method:'POST',credentials:'same-origin',signal:input.signal,
    headers:{'content-type':'application/json','if-match':input.questionVersionId,'idempotency-key':input.idempotencyKey},body:JSON.stringify({reviewed:true})});
  const body:unknown=await response.json();
  input.signal?.throwIfAborted();
  if(!response.ok) {
    const code=record(body)&&record(body.error)?body.error.code:undefined;
    throw new Error(typeof code==='string'&&['question_version_conflict','confirmation_idempotency_conflict','question_review_required','not_found','origin_not_allowed'].includes(code)?code:'confirmation_unavailable');
  }
  if(!record(body)||!record(body.data)||body.data.questionId!==input.questionId
    ||body.data.questionVersionId!==input.questionVersionId||body.data.status!=='ready') throw new Error('invalid_confirmation_acknowledgement');
  return {questionId:input.questionId,questionVersionId:input.questionVersionId,status:'ready' as const};
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
