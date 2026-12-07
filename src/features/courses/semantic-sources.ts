import {createHash} from 'node:crypto';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {readSemanticLibrarySources,SemanticSearchUnavailable,type SemanticScope,type EmbeddingEnergy} from '@/features/tutoring/library-embeddings';
import {rankRetrievedSources} from '@/features/tutoring/source-ranks';
import {validateAssistantContext,type AssistantContext} from './assistant-context';
import type {CourseSource} from './model';
import type {CourseActor} from './store';

/** Resolve authorization using IDs only. No course corpus is loaded into Node. */
export async function assistantSearchScope(runtime:PostgresRuntime,actor:CourseActor,context:AssistantContext,versionId?:string):Promise<SemanticScope[]>{
 return runtime.withTenant({learnerId:actor.learnerId},async tx=>{
  await validateAssistantContext(tx,actor,context);
  const own=await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL',[actor.workspaceId,actor.learnerId]);
  if(!own.rows.length)throw Error('not_found');
  let scope:SemanticScope[]=[{workspaceId:actor.workspaceId,documentVersionId:versionId??null}];
  if(context.kind==='selection'){
   const refs=(await tx.query<{ids:string[]}>(`SELECT ARRAY(SELECT DISTINCT value FROM jsonb_array_elements_text(coalesce(body->'sourceVersionIds','[]')) value UNION SELECT DISTINCT s->>'documentVersionId' FROM jsonb_array_elements(coalesce(body->'sources','[]')) s) AS ids FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3`,[context.noteId,actor.workspaceId,actor.learnerId])).rows[0]?.ids??[];
   scope=refs.filter(id=>!versionId||id===versionId).map(documentVersionId=>({workspaceId:actor.workspaceId,documentVersionId}));
  }else if(context.kind==='classroom'){
   scope=[];
   const rows=(await tx.query<{workspaceId:string;documentVersionId:string}>(`SELECT m->>'workspaceId' AS "workspaceId",m->>'documentVersionId' AS "documentVersionId" FROM classroom_records r CROSS JOIN LATERAL jsonb_array_elements(r.materials) m JOIN workspaces w ON w.id=(m->>'workspaceId')::uuid AND w.created_by_learner_id=$3 AND w.deleted_at IS NULL WHERE r.id=$1 AND r.workspace_id=$2 AND r.learner_id=$3`,[context.classroomId,actor.workspaceId,actor.learnerId])).rows;
   scope.push(...rows.filter(s=>!versionId||s.documentVersionId===versionId));
   const local=(await tx.query<{documentVersionId:string}>(`SELECT document_version_id AS "documentVersionId" FROM course_note_sections WHERE session_id=$1 AND workspace_id=$2 AND document_version_id IS NOT NULL
    UNION SELECT unnest(material_version_ids) FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3`,[context.classroomId,actor.workspaceId,actor.learnerId])).rows;
   scope.push(...local.filter(s=>!versionId||s.documentVersionId===versionId).map(s=>({...s,workspaceId:actor.workspaceId})));
  }
  return scope;
 });
}
async function recentTranscript(runtime:PostgresRuntime,actor:CourseActor,context:AssistantContext):Promise<CourseSource[]>{
 if(context.kind!=='classroom')return [];
 const selection=context.selection?.kind==='transcript'?context.selection:undefined;
 const rows=await runtime.withTenant(actor,tx=>tx.query<{startMs:number;endMs:number;text:string}>(`WITH recent AS(
  SELECT start_ms,end_ms,text_content,
   CASE WHEN sequence BETWEEN $5::integer AND $6::integer THEN 0 ELSE 1 END AS priority,
   CASE WHEN $4::integer IS NULL THEN -start_ms ELSE abs(start_ms-$4) END AS distance
  FROM course_session_slices WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND state='ready' AND text_content<>''
  AND ($4::integer IS NULL OR (end_ms>=$4-120000 AND start_ms<=$4+120000)) ORDER BY priority,distance,start_ms DESC LIMIT 8
 ),bounded AS(SELECT *,sum(length(text_content)) OVER(ORDER BY priority,distance,start_ms DESC) AS characters FROM recent)
 SELECT start_ms AS "startMs",end_ms AS "endMs",text_content AS text FROM bounded WHERE characters<=12000 ORDER BY start_ms`,[context.classroomId,actor.workspaceId,actor.learnerId,context.atMs??null,selection?.from??null,selection?.to??null]));
 return rows.rows.map(row=>{const sourceHash=createHash('sha256').update(row.text).digest('hex');return {id:'transcript:'+sourceHash,kind:'transcript',classroomId:context.classroomId,documentVersionId:context.classroomId,title:'课堂原话',page:0,...row,sourceHash};});
}
export async function retrieveAssistantSources(runtime:PostgresRuntime,actor:CourseActor,context:AssistantContext,question:string,energy:EmbeddingEnergy,options:{versionId?:string;signal?:AbortSignal}={}){
 const scope=await assistantSearchScope(runtime,actor,context,options.versionId),transcript=await recentTranscript(runtime,actor,context);
 let matches:Awaited<ReturnType<typeof readSemanticLibrarySources>>;
 try{matches=await readSemanticLibrarySources(runtime,actor.learnerId,question,{workspaceId:actor.workspaceId,scope,energy,signal:options.signal});}
 catch(error){
  options.signal?.throwIfAborted();
  if(error instanceof Error&&['ai_consent_required','account_banned','energy_insufficient','energy_confirmation_required','not_found'].includes(error.message))throw error;
  if(!transcript.length)throw error instanceof SemanticSearchUnavailable?error:new SemanticSearchUnavailable('semantic_search_unavailable');
  matches=[];
 }
 const sources:CourseSource[]=matches.map(s=>({id:s.id,workspaceId:s.workspaceId,documentVersionId:s.documentVersionId,title:s.title,page:s.page,text:s.text,...(s.recognizedFromImage?{recognizedFromImage:true}:{}),...(s.startMs==null?{}:{startMs:s.startMs}),...(s.classroomId?{classroomId:s.classroomId}:{})}));
 return {sources:rankRetrievedSources([...sources,...transcript],question).slice(0,12),scope};
}
export async function authorizedHistoryBlocks(runtime:PostgresRuntime,actor:CourseActor,scope:SemanticScope[],ids:string[]){
 if(!ids.length||!scope.length)return new Set<string>();
 const rows=await runtime.withTenant({learnerId:actor.learnerId},tx=>tx.query<{id:string}>(`SELECT b.id FROM blocks b JOIN documents d ON d.current_version_id=b.document_version_id AND d.deleted_at IS NULL
  JOIN workspaces w ON w.id=b.workspace_id AND w.created_by_learner_id=$1 AND w.deleted_at IS NULL
  JOIN workspace_members m ON m.workspace_id=w.id AND m.learner_id=$1 AND m.role IN('owner','editor')
  WHERE b.id=ANY($2::uuid[]) AND b.deleted_at IS NULL AND EXISTS(SELECT 1 FROM jsonb_to_recordset($3::jsonb) s("workspaceId" uuid,"documentVersionId" uuid) WHERE s."workspaceId"=b.workspace_id AND (s."documentVersionId" IS NULL OR s."documentVersionId"=b.document_version_id))`,[actor.learnerId,ids,JSON.stringify(scope)]));
 return new Set(rows.rows.map(r=>r.id));
}
