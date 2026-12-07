import {readCourseBody} from './request-body';
import {uuid} from './classroom-store';
import {createHash} from 'node:crypto';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {createQuestionGenerationRequestModule} from '@/features/questions/question-generation-request-module';
import {createFlashcardGenerationRequestModule} from '@/features/flashcards/generation-request-module';
import {createFlashcardDeckModule} from '@/features/flashcards/deck-create-module';
import {getJobDispatcherServer} from '@/features/jobs/dispatcher-server';
import {validateAssistantContext,assistantSources} from './assistant-context';
import {retrieveSources,type CourseSource} from './model';
import type {CourseActor} from './store';
import {currentGenerationLocale} from '@/i18n/generation';
import type {Locale} from '@/i18n/locale';

const noteDeckTitles:Record<Locale,string>={'zh-CN':'笔记重点','zh-Hant':'筆記重點',en:'Key points from notes',ja:'ノートの要点',ko:'노트 핵심 내용',es:'Puntos clave de los apuntes'};
export function noteLearningKey(noteId:string,kind:string,context:unknown,sources:unknown,locale=currentGenerationLocale()){
 const hash=createHash('sha256').update(JSON.stringify({scopeVersion:1,context,sources,...(locale==='zh-CN'?{}:{outputLocale:locale})})).digest('hex').slice(0,32);
 return 'note-selection:'+noteId+':'+kind+':'+hash;
}
export function noteLearningDeckKey(noteId:string,locale=currentGenerationLocale()){
 return locale==='zh-CN'?'note-selection:'+noteId:'note-selection:language:'+locale;
}
/** Reuse course retrieval within each authorized block; keep exact source excerpts and identity. */
export function selectedLearningSources<T extends {sourceQuote:string}>(sources:T[],quote:string):T[]{
 return sources.flatMap(source=>{
  const paragraphs=source.sourceQuote.split(/\n\s*\n/).filter(text=>text.trim());
  const candidates=paragraphs.flatMap(text=>text.length<=2000?[text]:[...new Intl.Segmenter('zh-CN',{granularity:'sentence'}).segment(text)].map(s=>s.segment));
  const match=retrieveSources(candidates.filter(text=>text.length<=2000).map((text,index)=>({id:String(index),title:'',text})),quote,1)[0];
  return match?[{...source,sourceQuote:match.text}]:[];
 });
}
export async function noteLearning(request:Request,runtime:PostgresRuntime,a:CourseActor){
 if(request.method==='GET'){
  const id=new URL(request.url).searchParams.get('job');if(!uuid(id))throw Error('invalid_request');return runtime.withTenant(a,async tx=>{
   const row=(await tx.query<{id:string;state:string;type:string;checkpoint:{questionVersionIds?:string[];cardVersionIds?:string[]};error_code?:string}>("SELECT id,state,type,checkpoint,error_code FROM jobs WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND idempotency_key LIKE 'note-selection:%'",[id,a.workspaceId,a.learnerId])).rows[0];if(!row)throw Error('not_found');
   return {jobId:row.id,state:row.state,kind:row.type==='flashcards.generate'?'flashcards':'questions',versionIds:row.checkpoint?.questionVersionIds??row.checkpoint?.cardVersionIds??[],error:row.error_code,learnerId:a.learnerId};
  });
 }
 const body=JSON.parse((await readCourseBody(request,12000)).toString());if(!['practice','cards'].includes(body.kind))throw Error('invalid_request');
 const context=await runtime.withTenant(a,async tx=>{await requireSiteOrTaskConsent(tx,a.learnerId,undefined);return validateAssistantContext(tx,a,{kind:'selection',noteId:body.noteId,version:body.version,quote:body.quote});});if(context.kind!=='selection')throw Error('invalid_request');
 const sources=retrieveSources(await assistantSources(runtime,a,context),context.quote,3);if(!sources.length)throw Error('sources_not_ready');
 const selected:CourseSource[]=sources.filter(s=>s.documentVersionId===sources[0].documentVersionId);
 const scheduled=await runtime.withTenant(a,async tx=>{
  const scoped:PostgresRuntime={withTenant:async(actor,run)=>{if(actor.workspaceId!==a.workspaceId||actor.learnerId!==a.learnerId)throw Error('not_found');return run(tx);},close:async()=>{}};
  const original=(await tx.query<{documentVersionId:string;pageId:string;blockId:string;bbox:[number,number,number,number];sourceQuote:string;sourceHash:string;sourceRepresentation:'text'|'markdown'}>(`SELECT b.document_version_id AS "documentVersionId",b.page_id AS "pageId",b.id AS "blockId",b.bbox,sushua_source_representation(b.text,b.markdown,b.block_type::text,CASE WHEN b.block_type='table' AND nullif(b.markdown,'') IS NOT NULL THEN 'markdown' ELSE 'text' END) AS "sourceQuote",b.source_hash AS "sourceHash",CASE WHEN b.block_type='table' AND nullif(b.markdown,'') IS NOT NULL THEN 'markdown' ELSE 'text' END AS "sourceRepresentation" FROM blocks b JOIN document_versions v ON v.id=b.document_version_id JOIN documents d ON d.id=v.document_id WHERE b.id=ANY($1::uuid[]) AND b.workspace_id=$2 AND b.deleted_at IS NULL AND d.deleted_at IS NULL AND v.status='ready' AND d.current_version_id=v.id`,[selected.map(s=>s.id),a.workspaceId])).rows;
  const focused=selectedLearningSources(original,context.quote);if(!focused.length)throw Error('sources_not_ready');
  const key=noteLearningKey(context.noteId,body.kind,context,focused);
  if(body.kind==='practice')return (await createQuestionGenerationRequestModule(scoped).schedule(a,{documentVersionId:focused[0].documentVersionId,sourceSelection:focused,requestedCount:1,maxSourceCharacters:12000,idempotencyKey:key,budget:{maxCostFen:100,maxTokens:240000}})).job;
  const deck=await createFlashcardDeckModule(scoped).create(a,{workspaceId:a.workspaceId,title:noteDeckTitles[currentGenerationLocale()],clientKey:noteLearningDeckKey(context.noteId)});
  const result=await createFlashcardGenerationRequestModule(scoped).schedule(a,{deckId:deck.deck.id,documentVersionId:original[0].documentVersionId,requestedCount:3,idempotencyKey:key,budget:{maxCostFen:100,maxTokens:240000}});
  if(result.status==='created')await tx.query('SELECT set_flashcard_generation_sources_v1($1,$2::jsonb)',[result.job.id,JSON.stringify(focused)]);
  return result.job;
 });await getJobDispatcherServer().dispatch(scheduled);return {jobId:scheduled.id,state:'queued',kind:body.kind==='practice'?'questions':'flashcards',versionIds:[],learnerId:a.learnerId};
}
