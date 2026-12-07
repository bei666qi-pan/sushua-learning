import {generationText} from '@/i18n/generation';
import {v7 as uuid} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {currentUsageWork,settleLegacyNotePart} from '@/features/energy/server';
import {billSummaryPartUsage,usagePublication} from '@/features/energy/usage-server';
import {generatedMarkdownDocument} from './note-content';
import {compactSummaryEvidence} from './summary-progress';
import {NOTE_CHAPTER_BYTES,type NoteCursor} from './note-parts';
import {prepareNoteVisuals,enqueueNoteVisuals} from './note-visual-store';
import {validateCourseReferences} from './source-validation';
import type {CourseActor} from './store';
import type {CourseArtifact,CourseSource,NoteNode} from './model';

export type ChapterCheckpoint={planVersion:4;settingsHash:string;cursor:NoteCursor;prefixHash:string;parts:number;sourceChars:number;readingDirectoryId?:string;readingDirectoryFingerprint?:string};
export type NoteChapter={id:string;ordinal:number;title:string;version:number;topic:string;readingChapterId?:string};
export type NoteBookGeneration={state:string;deliveredRange?:{sourceChars:number;parts:number};errorCode?:string;resumeRequestId?:string;resumeWork?:{source:'course'|'work'|'job';id:string}};
type Job={id:string;lease_token:string;input:Record<string,unknown>};
const projection='a.id,a.kind,a.title,a.body,a.version,a.created_at AS "createdAt",a.updated_at AS "updatedAt"';

export function appendChapterBody(current:Record<string,unknown>|undefined,nodes:NoteNode[],sources:CourseSource[],chars:number):Record<string,unknown>&{content:NoteNode;sources:CourseSource[];summaryInputChars:number}{
 const combined=new Map(((current?.sources??[]) as CourseSource[]).map(s=>[s.id,{...s}]));
 for(const source of sources){const prior=combined.get(source.id);combined.set(source.id,prior?{...prior,text:prior.text===source.text?prior.text:prior.text+source.text}:source);}
 const references=[...combined.values()],labels=new Map(references.map((s,i)=>[s.id,String(i+1)]));
 const renumber=(node:NoteNode):NoteNode=>({...node,...(node.type==='sourceCitation'?{attrs:{...node.attrs,label:labels.get(String(node.attrs?.id))??node.attrs?.label}}:{}),...(node.content?{content:node.content.map(renumber)}:{})});
 return compactSummaryEvidence({...current,noteRole:'material-summary-chapter',contentFormat:'tiptap-markdown-v1',content:{type:'doc',content:[...((current?.content as NoteNode|undefined)?.content??[]),...nodes.map(renumber)]},sources:references,summaryInputChars:Number(current?.summaryInputChars??0)+chars});
}
export async function publishSummaryPart(runtime:PostgresRuntime,actor:CourseActor,job:Job,part:{markdown:string;sources:CourseSource[];receipt:unknown;topic:string;title:string},next:ChapterCheckpoint,totalChars:number,coverage:unknown){
 return usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
  const usage=currentUsageWork();if(usage)await tx.query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
  const locked=(await tx.query<{note_checkpoint:ChapterCheckpoint}>("SELECT note_checkpoint FROM course_jobs WHERE id=$1 AND lease_token=$2 AND state='running' AND lease_until>now() FOR UPDATE",[job.id,job.lease_token])).rows[0];
  if(!locked)throw Error('job_cancelled');
  if(locked.note_checkpoint?.planVersion===4&&locked.note_checkpoint.parts>=next.parts)return;
  await validateCourseReferences(tx,actor,part.sources);
  if(usage)await billSummaryPartUsage(usage,tx,part,next.parts-1);
  const root={...(next.readingDirectoryId?{readingDirectoryId:next.readingDirectoryId,readingDirectoryFingerprint:next.readingDirectoryFingerprint}:{}),noteRole:'material-summary',noteLayout:'chapters-v1',content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:generationText('请更新客户端或在网页版阅读完整笔记。','Update the app or open this note on the web to read all chapters.')}]}]},sourceVersionIds:[job.input.documentVersionId],sourceTitles:[job.input.title],coverage,sourceChars:next.sourceChars,totalChars};
  await tx.query(`INSERT INTO course_artifacts(id,workspace_id,learner_id,kind,title,body) VALUES($1,$2,$3,'note',$4,$5) ON CONFLICT(id) DO UPDATE SET body=course_artifacts.body||excluded.body,version=course_artifacts.version+1,updated_at=now()`,[job.id,actor.workspaceId,actor.learnerId,String(job.input.title??generationText('资料','Material'))+generationText(' · 总结笔记',' · Summary notes'),JSON.stringify(root)]);
  const last=(await tx.query<CourseArtifact&{ordinal:number;topic:string}>(`SELECT ${projection},c.ordinal,c.topic FROM course_note_chapters c JOIN course_artifacts a ON a.id=c.chapter_id WHERE c.root_id=$1 ORDER BY c.ordinal DESC LIMIT 1 FOR UPDATE OF a`,[job.id])).rows[0];
  let nodes=generatedMarkdownDocument(part.markdown,part.sources).content??[];
  const sameTopic=last&&(part.topic?last.topic===part.topic:Number(last.body.summaryInputChars??0)<48000);
  if(sameTopic&&nodes[0]?.type==='heading')nodes=nodes.slice(1);
  let body=appendChapterBody(sameTopic?last.body:undefined,nodes,part.sources,next.sourceChars-(locked.note_checkpoint?.sourceChars??0));
  let chapterId=sameTopic?last.id:uuid(),ordinal=sameTopic?last.ordinal:(last?.ordinal??-1)+1;
  const bodyBytes=(await tx.query<{bytes:number}>('SELECT octet_length($1::jsonb::text) AS bytes',[JSON.stringify(body)])).rows[0].bytes;
  if(bodyBytes>NOTE_CHAPTER_BYTES){chapterId=uuid();ordinal=(last?.ordinal??-1)+1;body=appendChapterBody(undefined,nodes,part.sources,next.sourceChars-(locked.note_checkpoint?.sourceChars??0));}
  if(Buffer.byteLength(JSON.stringify(body))>NOTE_CHAPTER_BYTES)throw Error('note_block_too_large');
  body={...body,...(next.readingDirectoryId?{readingChapterId:part.topic,readingDirectoryId:next.readingDirectoryId}:{}),summaryRootId:job.id,sourceVersionIds:[job.input.documentVersionId],content:await prepareNoteVisuals(tx,actor,chapterId,chapterId===last?.id?last.version+1:1,body.content as NoteNode)};
  if(Buffer.byteLength(JSON.stringify(body))>NOTE_CHAPTER_BYTES)throw Error('note_block_too_large');
  const heading=(node:NoteNode):string=>node.text??node.content?.map(heading).join('')??'';
  const title=(chapterId===last?.id?last.title:part.title||heading(nodes.find(n=>n.type==='heading')??{type:'text'})||`章节 ${ordinal+1}`).slice(0,200);
  const saved=(await tx.query<{version:number}>(`INSERT INTO course_artifacts(id,workspace_id,learner_id,kind,title,body) VALUES($1,$2,$3,'note',$4,$5) ON CONFLICT(id) DO UPDATE SET body=excluded.body,version=course_artifacts.version+1,updated_at=now() RETURNING version`,[chapterId,actor.workspaceId,actor.learnerId,title,JSON.stringify(body)])).rows[0];
  await tx.query('INSERT INTO course_note_chapters(root_id,chapter_id,workspace_id,learner_id,ordinal,topic) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(chapter_id) DO NOTHING',[job.id,chapterId,actor.workspaceId,actor.learnerId,ordinal,part.topic]);
  await enqueueNoteVisuals(tx,actor,chapterId,saved.version,body.content as NoteNode,body.sources as CourseSource[]);
  await tx.query(`UPDATE course_jobs SET result=id,note_checkpoint=$3::jsonb,note_delivery=$4::jsonb,error_code=NULL,energy_need=NULL,resume_request_id=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2`,[job.id,job.lease_token,JSON.stringify(next),JSON.stringify({version:1,parts:next.parts,sourceChars:next.sourceChars})]);
  await settleLegacyNotePart(tx,next.sourceChars);
 }));
}

export async function readNoteChapters(runtime:PostgresRuntime,actor:CourseActor,root:string,cursor=-1){
 return runtime.withTenant(actor,async tx=>{
  const note=(await tx.query<CourseArtifact>(`SELECT ${projection} FROM course_artifacts a WHERE id=$1 AND workspace_id=$2 AND learner_id=$3`,[root,actor.workspaceId,actor.learnerId])).rows[0];
  if(note?.body.noteLayout!=='chapters-v1')throw Error('not_found');
  const rows=(await tx.query<NoteChapter>(`SELECT a.id,a.title,a.version,c.ordinal,c.topic,a.body->>'readingChapterId' AS "readingChapterId" FROM course_note_chapters c JOIN course_artifacts a ON a.id=c.chapter_id WHERE c.root_id=$1 AND c.ordinal>$2 ORDER BY c.ordinal LIMIT 51`,[root,cursor])).rows;
  const generation=(await tx.query<NoteBookGeneration>(`SELECT state,note_delivery AS "deliveredRange",error_code AS "errorCode",resume_request_id AS "resumeRequestId",coalesce(energy_need->'work',jsonb_build_object('source','course','id',id)) AS "resumeWork" FROM course_jobs WHERE id=$1`,[root])).rows[0];
  return {learnerId:actor.learnerId,note,generation,chapters:rows.slice(0,50),...(rows.length>50?{nextCursor:rows[49].ordinal}:{})};
 });
}
export async function readNoteChapter(runtime:PostgresRuntime,actor:CourseActor,root:string,id:string){
 return runtime.withTenant(actor,async tx=>{
  const note=(await tx.query<CourseArtifact>(`SELECT ${projection} FROM course_artifacts a JOIN course_note_chapters c ON c.chapter_id=a.id WHERE c.root_id=$1 AND a.id=$2 AND a.workspace_id=$3 AND a.learner_id=$4`,[root,id,actor.workspaceId,actor.learnerId])).rows[0];
  if(!note)throw Error('not_found');return {learnerId:actor.learnerId,note};
 });
}
