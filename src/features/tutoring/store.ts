import {currentGenerationLocale} from '@/i18n/generation';
import {tutorProgress} from './progress';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import {parseJobEnvelope} from '@sushua/job-contracts';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {publicTutorOutput,type TutorMode,type TutorOutput,type TutorSource} from './contracts';
import {exactSourceQuote} from '@/features/questions/source-quote-match';
// responseId/retestId are server-only fields; the public request parser rejects them.
// A delayed exercise must keep the original response even if the same attempt is answered again.
export type TutorRequest={questionVersionId:string;attemptId:string;mode:TutorMode;parentId?:string;stepId?:string;causeCode?:string;responseId?:string;retestId?:string};
export type TutorContext={workspaceId:string;question:{type:string;stem:string;options:unknown;answer:string[]};sources:TutorSource[];response?:{response:string[];correctness:string}};
export type TutorRow={request_key?:string;job_id:string;learner_id:string;workspace_id:string;question_version_id:string;attempt_id:string;mode:TutorMode;request:TutorRequest;context_hash:string;output:TutorOutput|null;selected_answer:string|null;state:string;progress?:unknown;error_code:string|null};
export const contextHash=(context:TutorContext)=>createHash('sha256').update(JSON.stringify(context)).digest('hex');
// Prefer a literal span for whitespace-equivalent citations, including older questions.
// Legacy citations that joined separate verified sentences still get a contiguous excerpt.
export function groundedTutorQuote(quote:string,blockText:string):string|null{
 const text=blockText.trim();if(!text)return null;
 const exact=exactSourceQuote(text,quote);if(exact)return exact;
 const matches=quote.split(/[。！？!?；;\n]+/).map(s=>s.trim()).filter(s=>s.length>=8).flatMap(s=>{const start=text.indexOf(s);return start<0?[]:[{start,end:start+s.length}];});
 if(!matches.length)return null;
 let start=Math.min(...matches.map(m=>m.start)),end=Math.max(...matches.map(m=>m.end));
 if(end-start>1600){const longest=matches.reduce((a,b)=>b.end-b.start>a.end-a.start?b:a);start=longest.start;end=longest.end;}
 return text.slice(Math.max(0,start-40),Math.min(text.length,end+40));
}
// Resolve all teaching evidence under the learner's current access. No client supplied answer/source/prompt is accepted.
export async function loadTutorContext(tx:TenantTransaction,learnerId:string,input:TutorRequest):Promise<TutorContext>{
 const {query}=tx;
 const question=await query<{workspaceId:string;type:string;stem:string;options:unknown;answer:string[]}>(`SELECT v.workspace_id AS "workspaceId",q.type,v.stem,v.options,v.answer FROM question_versions v JOIN questions q ON q.id=v.question_id JOIN workspaces w ON w.id=v.workspace_id AND w.deleted_at IS NULL JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$2 AND m.role IN ('owner','editor') JOIN attempts a ON a.id=$3 AND a.workspace_id=w.id AND a.learner_id=$2 WHERE v.id=$1 AND q.status='ready'`,[input.questionVersionId,learnerId,input.attemptId]);
 const q=question.rows[0];if(!q)throw new Error('tutor_not_found');
 const response=input.retestId
  ?(await query<{response:string[];correctness:string}>(`SELECT original_response->'response' AS response,original_response->>'correctness' AS correctness FROM course_retests WHERE id=$1 AND learner_id=$2 AND workspace_id=$3 AND attempt_id=$4 AND question_version_id=$5`,[input.retestId,learnerId,q.workspaceId,input.attemptId,input.questionVersionId])).rows[0]
  :(await query<{response:string[];correctness:string}>('SELECT response,correctness FROM responses WHERE attempt_id=$1 AND question_version_id=$2 AND ($3::uuid IS NULL OR id=$3) ORDER BY sequence DESC LIMIT 1',[input.attemptId,input.questionVersionId,input.responseId??null])).rows[0];
 if(input.mode!=='hint'&&!response)throw new Error('tutor_answer_required');
 const sources=await query<TutorSource&{blockText:string}>(`SELECT DISTINCT s.document_version_id AS "documentVersionId",s.page_id AS "pageId",s.block_id AS "blockId",s.bbox,s.source_quote AS "sourceQuote",s.source_hash AS "sourceHash",p.page_number AS "pageNumber",sushua_source_representation(b.text,b.markdown,b.block_type::text,s.source_representation) AS "blockText" FROM question_sources s JOIN blocks b ON b.id=s.block_id AND b.page_id=s.page_id AND b.document_version_id=s.document_version_id AND b.workspace_id=s.workspace_id AND b.source_hash=s.source_hash AND b.deleted_at IS NULL JOIN pages p ON p.id=s.page_id JOIN document_versions dv ON dv.id=s.document_version_id AND dv.status='ready' JOIN documents d ON d.id=dv.document_id AND d.deleted_at IS NULL WHERE s.question_version_id=$1 ORDER BY "pageNumber","blockId","sourceQuote" LIMIT 12`,[input.questionVersionId]);
 let remaining=12000;const packed=sources.rows.flatMap(({blockText,...source})=>{const matched=groundedTutorQuote(source.sourceQuote,blockText??'');const quote=matched?.slice(0,remaining);if(!quote)return [];remaining-=quote.length;return [{...source,sourceQuote:quote}];});
 if(!packed.length)throw new Error('tutor_sources_unavailable');
 return {workspaceId:q.workspaceId,question:{type:q.type,stem:q.stem,options:q.options,answer:q.answer},sources:packed,...(input.mode==='hint'?{}:{response})};
}
export async function resolveTutorFocus(tx:TenantTransaction,learnerId:string,input:TutorRequest){
 if(!['clarify','example','drill','check'].includes(input.mode)){
  if(input.parentId||input.stepId||input.causeCode)throw new Error('tutor_focus_invalid');return undefined;
 }
 if(!input.parentId)throw new Error('tutor_focus_invalid');
 const parent=(await tx.query<TutorRow>(`SELECT l.*,j.state FROM learning_assists l JOIN jobs j ON j.id=l.job_id WHERE l.job_id=$1 AND l.learner_id=$2 AND l.attempt_id=$3 AND l.question_version_id=$4 AND j.state='succeeded'`,[input.parentId,learnerId,input.attemptId,input.questionVersionId])).rows[0];
 if(parent?.output?.kind!=='lesson')throw new Error('tutor_focus_invalid');
 // A reused explanation is checked against the retest's immutable original
 // response and live sources, rather than a later response in the same attempt.
 const current=await loadTutorContext(tx,learnerId,input.retestId?{...input,mode:'explain'}:parent.request);if(contextHash(current)!==parent.context_hash)throw new Error('tutor_focus_invalid');
 if(input.stepId&&input.causeCode)throw new Error('tutor_focus_invalid');
 const step=parent.output.steps.find(s=>s.id===input.stepId);
 const cause=parent.output.possibleCauses.find(c=>c.code===input.causeCode);
 if(['clarify','example'].includes(input.mode)&&!step)throw new Error('tutor_focus_invalid');
 if(input.mode!=='check'&&!step&&!cause)throw new Error('tutor_focus_invalid');
 if((input.stepId&&!step)||(input.causeCode&&!cause))throw new Error('tutor_focus_invalid');
 return step?{step}:cause?{confirmedPossibleCause:cause}:{summary:parent.output.summary};
}
export async function scheduleTutorTx(tx:TenantTransaction,learnerId:string,input:TutorRequest,key:string){
  await requireSiteOrTaskConsent(tx,learnerId,undefined);
  const context=await loadTutorContext(tx,learnerId,input);await resolveTutorFocus(tx,learnerId,input);
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('tutor:'||$1,0))",[learnerId]);
  await tx.query("SELECT set_config('app.workspace_id',$1,true)",[context.workspaceId]);
  const requestHash=createHash('sha256').update(JSON.stringify({...input,...(currentGenerationLocale() !== "zh-CN" ? {outputLocale:currentGenerationLocale()} : {})})).digest('hex');
  const existing=(await tx.query(`SELECT id FROM jobs WHERE learner_id=$1 AND workspace_id=$2 AND type='learning.assist' AND idempotency_key=$3`,[learnerId,context.workspaceId,key])).rows[0];
  if(!existing){
   const count=(await tx.query<{count:string}>("SELECT count(*) FROM learning_assists WHERE learner_id=$1 AND created_at>now()-interval '1 hour'",[learnerId])).rows[0];
   if(Number(count.count)>=60)throw new Error('tutor_rate_limited');
  }
  const raw=(await tx.query<{result:{job:Record<string,unknown>;status:string}}>('SELECT submit_job_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',[uuidv7(),input.questionVersionId,'learning.assist',context.workspaceId,key,requestHash,0,{},1,uuidv7(),learnerId,new Date()])).rows[0].result;
  const j=raw.job;
  if(raw.status==='created')await tx.query('INSERT INTO learning_assists(job_id,learner_id,workspace_id,question_version_id,attempt_id,mode,request,context_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[j.id,learnerId,context.workspaceId,input.questionVersionId,input.attemptId,input.mode,input,contextHash(context)]);
  return parseJobEnvelope({schemaVersion:j.schema_version,id:j.id,type:j.type,workspaceId:j.workspace_id,learnerId:j.learner_id,resourceId:j.resource_id,idempotencyKey:j.idempotency_key,traceId:j.trace_id,requestedAt:new Date(String(j.requested_at)).toISOString(),priority:j.priority,budget:j.budget});
}
export function createTutorStore(runtime:PostgresRuntime){return {
 async schedule(learnerId:string,input:TutorRequest,key:string){return runtime.withTenant({learnerId},tx=>scheduleTutorTx(tx,learnerId,input,key));},
 async read(learnerId:string,questionVersionId:string,attemptId:string){return runtime.withTenant({learnerId},async tx=>{
  const rows=(await tx.query<TutorRow>(`SELECT l.*,j.state,j.error_code,j.progress,j.idempotency_key AS request_key FROM learning_assists l JOIN jobs j ON j.id=l.job_id WHERE l.learner_id=$1 AND l.question_version_id=$2 AND l.attempt_id=$3 ORDER BY l.created_at DESC,l.job_id DESC LIMIT 30`,[learnerId,questionVersionId,attemptId])).rows;
  if(!rows.length)return [];
  const items=[];const contexts=new Map<string,{hash:string;sources:TutorSource[]}|null>();
  for(const row of rows){const item=await (async()=>{
   let sources:TutorSource[]=[];
   try{const mode=row.mode==='hint'?'hint':'explain',contextKey=mode+':'+(row.request.retestId??row.request.responseId??'latest');if(!contexts.has(contextKey)){try{const context=await loadTutorContext(tx,learnerId,{...row.request,mode});contexts.set(contextKey,{hash:contextHash(context),sources:context.sources});}catch{contexts.set(contextKey,null);}}const context=contexts.get(contextKey);if(!context||context.hash!==row.context_hash)throw new Error('changed');sources=context.sources;}
   catch{return {requestKey:row.request_key,id:row.job_id,mode:row.mode,state:'failed',error:'tutor_context_changed'};}
   const done=row.state==='succeeded'&&row.output;
   const retryRequest={...row.request};delete retryRequest.responseId;delete retryRequest.retestId;
   return {requestKey:row.request_key,id:row.job_id,mode:row.mode,state:row.state,progress:tutorProgress(row.mode,row.state,row.progress),error:row.error_code,retryRequest,output:done?publicTutorOutput(row.output,!!row.selected_answer):null,sources:done&&row.mode!=='hint'&&(row.output?.kind!=='drill'||row.selected_answer)?sources:[],selectedAnswer:row.selected_answer,correct:row.output?.kind==='drill'&&row.selected_answer?row.output.answer.includes(row.selected_answer):null,focus:row.request.stepId??row.request.causeCode??null};
  })();items.push(item);}
  return items;
 });},
 async answer(learnerId:string,id:string,answer:string){return runtime.withTenant({learnerId},async tx=>{
  const row=(await tx.query<TutorRow>(`SELECT l.*,j.state FROM learning_assists l JOIN jobs j ON j.id=l.job_id WHERE l.job_id=$1 AND l.learner_id=$2 FOR UPDATE OF l`,[id,learnerId])).rows[0];
  if(!row||row.state!=='succeeded'||row.output?.kind!=='drill')throw new Error('tutor_not_found');
  const context=await loadTutorContext(tx,learnerId,row.request);if(contextHash(context)!==row.context_hash)throw new Error('tutor_context_changed');
  if(!row.output.options.some(o=>o.id===answer))throw new Error('tutor_answer_invalid');
  if(row.selected_answer&&row.selected_answer!==answer)throw new Error('tutor_answer_conflict');
  await tx.query('UPDATE learning_assists SET selected_answer=$2,answered_at=coalesce(answered_at,now()) WHERE job_id=$1',[id,answer]);
  return {accepted:true};
 });}
};}
