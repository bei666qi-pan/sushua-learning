import {localizedFetch as fetch} from '@/i18n/browser';
import type {VariantStyle} from './variant-request';

export type VariantTarget={jobId:string;workspaceId:string;parentVersionId:string};
type RequestContext={signal?:AbortSignal};
type Submission={learnerId:string;workspaceId:string;questionId:string;parentVersionId:string;difficultyDelta:-1|0|1;style:VariantStyle;consent?:boolean;idempotencyKey:string}&RequestContext;
const states=['queued','running','succeeded','partially_succeeded','failed','dead_lettered','cancel_requested','cancelled'] as const;
export type VariantJobView={state:typeof states[number];reviewVersionId?:string};
class VariantParameterRejection extends Error{}
export function isVariantParameterRejection(error:unknown):error is Error{return error instanceof VariantParameterRejection;}

/** Reuse the same key and unchanged input after an uncertain HTTP result. */
export async function submitVariant(input:Submission,fetcher:typeof fetch=fetch):Promise<VariantTarget>{
  if(![input.learnerId,input.workspaceId,input.questionId,input.parentVersionId].every(uuid)||!key(input.idempotencyKey)
    ||![-1,0,1].includes(input.difficultyDelta)||!['same_style','new_context'].includes(input.style)) throw new Error('invalid_variant_request');
  const {response,body}=await request(`/api/v1/questions/${input.questionId}/variants`,{
    method:'POST',headers:{...headers(input.idempotencyKey),'x-sushua-learner-id':input.learnerId},body:JSON.stringify({parent_version_id:input.parentVersionId,
      difficulty_delta:input.difficultyDelta,style:input.style,max_source_characters:6000,
      budget:{max_tokens:4000}}),signal:input.signal,
  },fetcher);
  const data=record(body)?body.data:undefined;
  if(response.status!==202||!envelope(body)||!record(data)||!uuid(data.job_id)||data.resource_id!==input.parentVersionId
    ||data.status_url!==`/api/v1/jobs/${data.job_id}`||data.stream_url!==`/api/v1/jobs/${data.job_id}/stream`) throw new Error('invalid_variant_acknowledgement');
  return {jobId:data.job_id,workspaceId:input.workspaceId,parentVersionId:input.parentVersionId};
}

export async function readVariantJob(input:VariantTarget&RequestContext,fetcher:typeof fetch=fetch):Promise<VariantJobView>{
  validateTarget(input);
  const {body}=await request(`/api/v1/jobs/${input.jobId}`,{cache:'no-store',signal:input.signal},fetcher);
  return jobView(input,body);
}

export async function cancelVariantJob(input:VariantTarget&RequestContext&{idempotencyKey:string},fetcher:typeof fetch=fetch):Promise<VariantJobView>{
  validateTarget(input);
  if(!key(input.idempotencyKey)) throw new Error('invalid_variant_request');
  const {body}=await request(`/api/v1/jobs/${input.jobId}/cancel`,{method:'POST',headers:headers(input.idempotencyKey),
    body:JSON.stringify({reason:'learner_requested'}),signal:input.signal},fetcher);
  return jobView(input,body);
}

function jobView(input:VariantTarget,body:unknown):VariantJobView{
  const data=record(body)?body.data:undefined;
  if(!envelope(body)||!record(data)||data.id!==input.jobId||data.workspace_id!==input.workspaceId
    ||data.resource_id!==input.parentVersionId||data.type!=='question.variant'||!states.includes(data.state as VariantJobView['state'])) throw new Error('invalid_variant_job');
  const state=data.state as VariantJobView['state'];
  // A checkpoint or 100% progress can precede the terminal database commit.
  if(state!=='succeeded') return {state};
  const checkpoint=data.checkpoint;
  if(!record(checkpoint)||checkpoint.parentVersionId!==input.parentVersionId||!uuid(checkpoint.questionId)||!uuid(checkpoint.questionVersionId)) throw new Error('invalid_variant_job');
  return {state,reviewVersionId:checkpoint.questionVersionId};
}

async function request(url:string,init:RequestInit,fetcher:typeof fetch){
  init.signal?.throwIfAborted();
  const response=await fetcher(url,{...init,credentials:'same-origin'});
  let body:unknown;
  try{body=await response.json();}catch{init.signal?.throwIfAborted();throw new Error('variant_unavailable');}
  init.signal?.throwIfAborted();
  if(!response.ok){
    const code=record(body)&&record(body.error)?body.error.code:undefined;
    if(response.status===422&&typeof code==='string'&&['variant_difficulty_unavailable','variant_parent_concepts_required','variant_parent_sources_required','variant_source_budget_exceeded'].includes(code))throw new VariantParameterRejection(code);
    const allowed=['not_found','job_not_found','idempotency_conflict','origin_not_allowed','invalid_job_transition','learner_identity_changed',
      'variant_difficulty_unavailable','variant_parent_concepts_required','variant_parent_sources_required','variant_source_budget_exceeded'];
    throw new Error(typeof code==='string'&&allowed.includes(code)?code:'variant_unavailable');
  }
  return {response,body};
}
function validateTarget(input:VariantTarget){if(![input.jobId,input.workspaceId,input.parentVersionId].every(uuid)) throw new Error('invalid_variant_request');}
function headers(value:string){return {'content-type':'application/json','idempotency-key':value};}
function key(value:unknown):value is string{return typeof value==='string'&&value.trim().length>0&&value.length<=200;}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
function record(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function envelope(value:unknown){return record(value)&&record(value.meta)&&value.meta.schema_version==='sushua.api.v1';}
