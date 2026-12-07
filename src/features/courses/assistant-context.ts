import {createHash} from 'node:crypto';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {createCourseStore,type CourseActor} from './store';
import type {CourseSource,NoteNode} from './model';
import {verifiedSelectionRange,type SelectionRange} from './selection-range';
import {compactClassroomText,parseClassroomSelection,type ClassroomSelection} from './classroom-selection';
import {classroomTranscriptText} from '@/features/audio/asr-text';
import {liveTranscriptOrganizationSnapshot,type TranscriptOrganizationSnapshot,type TranscriptOrganizationSlice} from './transcript-organization-model';

export type AssistantContext={kind:'course'}|{kind:'classroom';classroomId:string;atMs?:number;selection?:ClassroomSelection}|{kind:'selection';noteId:string;version:number;quote:string;range?:SelectionRange};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f\d]{8}-[a-f\d]{4}-[47][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(v);
const plain=(n:NoteNode):string=>n.type==='hardBreak'?' ':n.text??(n.content??[]).map(plain).join(['paragraph','heading','codeBlock'].includes(n.type)?'':' ');
const compact=(s:string)=>s.replace(/\s+/g,' ').trim();
export function assistantContextKey(context:AssistantContext){return context.kind==='classroom'?'classroom:'+context.classroomId:context.kind==='selection'?'note:'+context.noteId:'course';}
export async function validateAssistantContext(tx:TenantTransaction,a:CourseActor,value:unknown):Promise<AssistantContext>{
 if(value===undefined)return {kind:'course'};
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_request');
 const c=value as Record<string,unknown>;
 if(c.kind==='course'&&Object.keys(c).length===1)return {kind:'course'};
 if(c.kind==='classroom'&&uuid(c.classroomId)&&Object.keys(c).every(k=>['kind','classroomId','atMs','selection'].includes(k))&&(c.atMs===undefined||Number.isSafeInteger(c.atMs)&&Number(c.atMs)>=0&&Number(c.atMs)<=14400000)){
  if(!(await tx.query('SELECT id FROM classroom_records WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[c.classroomId,a.workspaceId,a.learnerId])).rows.length)throw Error('not_found');
  if(c.selection!==undefined){
   const selection=parseClassroomSelection(c.selection);
   let text:string,atMs:number;
   if(selection.kind==='transcript'){
    const rows=(await tx.query<{sequence:number;startMs:number;text:string;state:string}>(`SELECT sequence,start_ms AS "startMs",text_content AS text,state FROM course_session_slices WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND sequence BETWEEN $4 AND $5 ORDER BY sequence LIMIT 102`,[c.classroomId,a.workspaceId,a.learnerId,selection.from,selection.to])).rows;
    if(rows[0]?.sequence!==selection.from||rows.at(-1)?.sequence!==selection.to||rows.some(row=>row.state!=='ready'))throw Error('sources_not_ready');
    text=rows.map(row=>classroomTranscriptText(row.text)).filter(Boolean).join('\n');atMs=rows[0].startMs;
   }else if(selection.kind==='organized'){
    const edit=(await tx.query<{content:NoteNode;snapshot:TranscriptOrganizationSnapshot}>("SELECT content,snapshot FROM course_transcript_edits WHERE id=$1 AND session_id=$2 AND workspace_id=$3 AND learner_id=$4 AND state='applied'",[selection.editId,c.classroomId,a.workspaceId,a.learnerId])).rows[0];
    if(!edit?.content||edit.snapshot.kind!=='live')throw Error('sources_not_ready');
    const range=edit.snapshot.section;
    const slices=(await tx.query<TranscriptOrganizationSlice>('SELECT sequence,start_ms AS "startMs",end_ms AS "endMs",text_content AS text,state FROM course_session_slices WHERE session_id=$1 AND start_ms>=$2 AND end_ms<=$3 ORDER BY start_ms',[c.classroomId,range.startMs,range.endMs])).rows;
    if(liveTranscriptOrganizationSnapshot(String(c.classroomId),range.startMs,range.endMs,slices).fingerprint!==edit.snapshot.fingerprint)throw Error('version_conflict');
    text=plain(edit.content);atMs=range.startMs;
   }else{
    const summary=(await tx.query<{input:Array<{startMs:number}>;result:{points:Array<{text:string;sourceIndices:number[]}>};startMs:number}>(`SELECT input,result,start_ms AS "startMs" FROM classroom_live_summaries WHERE id=$1 AND session_id=$2 AND workspace_id=$3 AND learner_id=$4 AND state='complete'`,[selection.summaryId,c.classroomId,a.workspaceId,a.learnerId])).rows[0];
    const points=summary?.result?.points.slice(selection.from,selection.to+1);
    if(!points?.length||!summary.result.points[selection.to])throw Error('sources_not_ready');
    text=points.map(point=>point.text).join('\n');atMs=summary.input?.[points[0].sourceIndices[0]]?.startMs??summary.startMs;
   }
   const selectedText=compactClassroomText(selection.kind==='transcript'?classroomTranscriptText(selection.quote):selection.quote);
   if(!selectedText||!(selection.kind==='organized'?text.replace(/\s+/g,'').includes(selectedText.replace(/\s+/g,'')):compactClassroomText(text).includes(selectedText)))throw Error('invalid_request');
   return {kind:'classroom',classroomId:c.classroomId,atMs,selection};
  }
  return {kind:'classroom',classroomId:c.classroomId,...(c.atMs===undefined?{}:{atMs:c.atMs as number})};
 }
 if(c.kind==='selection'&&uuid(c.noteId)&&Number.isSafeInteger(c.version)&&typeof c.quote==='string'&&c.quote.trim()&&c.quote.length<=2000&&Object.keys(c).every(k=>['kind','noteId','version','quote','range'].includes(k))){
  const note=(await tx.query<{version:number;body:{content:NoteNode}}>("SELECT version,body FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind='note'",[c.noteId,a.workspaceId,a.learnerId])).rows[0];
  if(!note)throw Error('not_found');if(note.version!==c.version)throw Error('version_conflict');
  if(!compact(plain(note.body.content)).includes(compact(c.quote)))throw Error('invalid_request');
  const range=c.range===undefined?undefined:verifiedSelectionRange(note.body.content,c.quote,c.range);
  if(c.range!==undefined&&!range)throw Error('invalid_request');
  return {kind:'selection',noteId:c.noteId,version:c.version as number,quote:c.quote.trim(),...(range?{range}:{})};
 }
 throw Error('invalid_request');
}
export async function assistantSources(runtime:PostgresRuntime,a:CourseActor,context:AssistantContext,documentVersionId?:string){
 await runtime.withTenant(a,tx=>validateAssistantContext(tx,a,context));
 const store=createCourseStore(runtime);
 if(context.kind==='course')return store.sources(a,documentVersionId);
 if(context.kind==='selection'){
  const note=await runtime.withTenant(a,async tx=>(await tx.query<{body:{sourceVersionIds?:string[];sources?:CourseSource[]}}>('SELECT body FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[context.noteId,a.workspaceId,a.learnerId])).rows[0]);
  const ids=new Set([...(note.body.sourceVersionIds??[]),...(note.body.sources??[]).map(s=>s.documentVersionId)]);
  return (await store.sources(a)).filter(s=>ids.has(s.documentVersionId));
 }
 const record=await runtime.withTenant(a,async tx=>(await tx.query<{materials:Array<{workspaceId:string;documentVersionId:string}>}>('SELECT materials FROM classroom_records WHERE id=$1',[context.classroomId])).rows[0]);
 const sources=(await store.sources(a)).filter(s=>!documentVersionId||s.documentVersionId===documentVersionId);
 for(const m of record.materials){try{sources.push(...await store.sources({...a,workspaceId:m.workspaceId},m.documentVersionId));}catch(e){if(!(e instanceof Error)||e.message!=='not_found')throw e;}}
 const rows=await runtime.withTenant(a,tx=>tx.query<{startMs:number;endMs:number;text:string}>("SELECT start_ms AS \"startMs\",end_ms AS \"endMs\",text_content AS text FROM course_session_slices WHERE session_id=$1 AND workspace_id=$2 AND learner_id=$3 AND state='ready' AND text_content<>'' ORDER BY start_ms LIMIT 1200",[context.classroomId,a.workspaceId,a.learnerId]));
 const nearby=context.atMs===undefined?rows.rows:rows.rows.filter(r=>r.endMs>=context.atMs!-120000&&r.startMs<=context.atMs!+120000);
 for(const row of nearby){const text=classroomTranscriptText(row.text);if(!text)continue;const hash=createHash('sha256').update(text).digest('hex');sources.push({id:'transcript:'+hash,kind:'transcript',classroomId:context.classroomId,documentVersionId:context.classroomId,title:'课堂原话',page:0,...row,text,sourceHash:hash});}
 return sources;
}
