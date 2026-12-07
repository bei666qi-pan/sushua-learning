import {createHash} from 'node:crypto';
import {v7 as uuid} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import type {CourseArtifact,CourseSource,NoteNode} from './model';
import {safeSummarySources,summaryContentSources,type SummaryCheckpoint} from './material-summary';
import {compactSummaryEvidence} from './summary-progress';
import {noteEditorContent} from './note-content';
import {notePrefixHash,noteChapterPages,EMPTY_NOTE_CURSOR,type NoteSource,type NoteCursor} from './note-parts';
import type {ChapterCheckpoint} from './chaptered-notes-store';
import {parseNoteSettings} from './progressive-model';

export function legacySummaryCursor(sources:NoteSource[],parts:SummaryCheckpoint['parts'],ignored:Set<string>):NoteCursor{
 let cursor={...EMPTY_NOTE_CURSOR};
 for(const source of parts.flatMap(part=>part.sources)){
  while(cursor.source<sources.length&&sources[cursor.source].id!==source.id&&ignored.has(sources[cursor.source].id))cursor={source:cursor.source+1,offset:0};
  const actual=sources[cursor.source];
  if(!actual||actual.id!==source.id||actual.documentVersionId!==source.documentVersionId||actual.workspaceId!==source.workspaceId||actual.title!==source.title||actual.page!==source.page||(actual.startMs??undefined)!==(source.startMs??undefined)||actual.text.slice(cursor.offset,cursor.offset+source.text.length)!==source.text)throw Error('sources_not_ready');
  cursor=cursor.offset+source.text.length===actual.text.length?{source:cursor.source+1,offset:0}:{source:cursor.source,offset:cursor.offset+source.text.length};
 }
 return cursor;
}
/** Convert only a resumed task, never completed historical notes or an uncertain paid call. */
export async function upgradeSummary(runtime:PostgresRuntime,actor:CourseActor,job:{id:string;lease_token:string;input:Record<string,unknown>}):Promise<boolean>{
 return runtime.withTenant(actor,async tx=>{
  const locked=(await tx.query<{note_checkpoint:SummaryCheckpoint;note_delivery:{parts?:number}|null}>("SELECT note_checkpoint,note_delivery FROM course_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() FOR UPDATE",[job.id,job.lease_token])).rows[0];if(!locked)throw Error('job_cancelled');
  const old=locked.note_checkpoint;
  if(old?.pending!==undefined||old?.response)return false;
  if((await tx.query("SELECT part FROM course_note_drafts WHERE job_id=$1 AND state='sent' LIMIT 1",[job.id])).rows.length)return false;
  const root=(await tx.query<CourseArtifact>('SELECT id,body,title,version FROM course_artifacts WHERE id=$1 FOR UPDATE',[job.id])).rows[0];
  if(old?.parts?.length&&(!root||locked.note_delivery?.parts!==old.parts.length))return false;
  const loaded=(await tx.query<NoteSource>(`SELECT b.id,b.workspace_id AS "workspaceId",b.document_version_id AS "documentVersionId",coalesce(nullif(b.markdown,''),b.text) AS text,d.filename AS title,p.page_number AS page,b.source_start_ms AS "startMs",b.block_type AS "blockType",b.heading_level AS "headingLevel" FROM blocks b JOIN pages p ON p.id=b.page_id JOIN documents d ON d.current_version_id=b.document_version_id WHERE b.workspace_id=$1 AND b.document_version_id=$2 AND b.deleted_at IS NULL AND d.deleted_at IS NULL AND coalesce(nullif(b.markdown,''),b.text,'')<>'' ORDER BY p.page_number,b.reading_order,b.id`,[actor.workspaceId,job.input.documentVersionId])).rows;
  const coverage=(await tx.query<{parse_coverage:unknown}>('SELECT parse_coverage FROM document_versions WHERE id=$1',[job.input.documentVersionId])).rows[0]?.parse_coverage;
  const sources=safeSummarySources(loaded,coverage) as NoteSource[],content=old?.planVersion===3?summaryContentSources(sources):sources;
  const kept=new Set(content.map(s=>s.id)),cursor=legacySummaryCursor(sources,old?.parts??[],new Set(sources.filter(s=>!kept.has(s.id)).map(s=>s.id)));
  const next:ChapterCheckpoint={planVersion:4,settingsHash:createHash('sha256').update(JSON.stringify(parseNoteSettings(job.input.noteSettings))).digest('hex'),cursor,prefixHash:notePrefixHash(sources,cursor).digest('hex'),parts:old?.parts?.length??0,sourceChars:(old?.parts??[]).reduce((n,p)=>n+p.sources.reduce((sum,s)=>sum+s.text.length,0),0)};
  if(root){
   const doc=noteEditorContent(root.body),groups:NoteNode[][]=[];let group:NoteNode[]=[];
   const level=Math.min(...(doc.content??[]).filter(n=>n.type==='heading').map(n=>Number(n.attrs?.level??1)));
   for(const node of doc.content??[]){if(node.type==='heading'&&Number(node.attrs?.level??1)===level&&group.length){groups.push(group);group=[];}group.push(node);}if(group.length)groups.push(group);
   const inherited={...root.body};delete inherited.originalContent;delete inherited.generationUsage;delete inherited.summaryProgress;delete inherited.noteLayout;
   const bodyFor=(nodes:NoteNode[])=>compactSummaryEvidence({...inherited,noteRole:'material-summary-chapter',summaryRootId:job.id,content:{type:'doc',content:nodes}});
   let ordinal=0;
   for(const nodes of groups.flatMap(group=>noteChapterPages(group,nodes=>Buffer.byteLength(JSON.stringify(bodyFor(nodes)))))){
    const id=uuid(),plain=(n:NoteNode):string=>n.text??n.content?.map(plain).join('')??'',title=plain(nodes.find(n=>n.type==='heading')??{type:'text'})||`章节 ${ordinal+1}`;
    const body=bodyFor(nodes);if(ordinal>0)delete (body as Record<string,unknown>).notebookId;
    await tx.query("INSERT INTO course_artifacts(id,workspace_id,learner_id,kind,title,body) VALUES($1,$2,$3,'note',$4,$5)",[id,actor.workspaceId,actor.learnerId,title.slice(0,200),JSON.stringify(body)]);
    await tx.query('INSERT INTO course_note_chapters(root_id,chapter_id,workspace_id,learner_id,ordinal,topic) VALUES($1,$2,$3,$4,$5,$6)',[job.id,id,actor.workspaceId,actor.learnerId,ordinal++,title]);
   }
   const body={...inherited,legacyVersion:root.version,noteLayout:'chapters-v1',content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'请更新客户端或在网页版阅读完整笔记。'}]}]},sources:[]};
   await tx.query('UPDATE course_artifacts SET body=$2::jsonb,version=version+1,updated_at=now() WHERE id=$1',[job.id,JSON.stringify(body)]);
  }
  // An already received but not yet checkpointed response retains its exact original range.
  const receipt=(await tx.query<{sources:CourseSource[]}>('SELECT sources FROM course_note_drafts WHERE job_id=$1 AND part=$2 AND state=\'complete\'',[job.id,next.parts])).rows[0];
  if(receipt){
   const tailCursor=legacySummaryCursor(sources,[...(old?.parts??[]),{sources:receipt.sources,markdown:'',receipt:null}],new Set(sources.filter(s=>!kept.has(s.id)).map(s=>s.id)));
   const chars=receipt.sources.reduce((n,s)=>n+s.text.length,0),end={...next,cursor:tailCursor,prefixHash:notePrefixHash(sources,tailCursor).digest('hex'),parts:next.parts+1,sourceChars:next.sourceChars+chars};
   await tx.query('UPDATE course_note_drafts SET source_plan=$3::jsonb WHERE job_id=$1 AND part=$2',[job.id,next.parts,JSON.stringify({sources:receipt.sources,chars,cursor:tailCursor,topic:'',title:'',from:next,next:end,budget:{maxOutputTokens:8192,maxReplyChars:24000}})]);
  }
  await tx.query("UPDATE course_jobs SET input=input||'{\"noteLayout\":\"chapters-v1\"}'::jsonb,note_checkpoint=$3::jsonb WHERE id=$1 AND lease_token=$2",[job.id,job.lease_token,JSON.stringify(next)]);
  return true;
 });
}
