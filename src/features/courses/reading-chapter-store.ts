import {createHash} from 'node:crypto';
import {v7 as uuid} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {ownNotebookCourse} from './notebook-store';
import type {CourseActor} from './store';
import type {CourseArtifact,NoteNode} from './model';
import {noteEditorContent} from './note-content';
import {readingUnits,explicitChapterStarts,chaptersFromStarts,chapterSources,assignNoteNodes,type ReadingSource,type ReadingDirectory,type NoteAssignment} from './reading-chapter-model';
import {readCourseBody} from './request-body';
import {noteChapterPages,NOTE_CHAPTER_BYTES} from './note-parts';

export const readingHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function readingSources(tx:TenantTransaction,actor:CourseActor,version:string):Promise<ReadingSource[]>{
 await ownNotebookCourse(tx,actor);
 const document=(await tx.query<{id:string}>(`SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$2 AND d.deleted_at IS NULL AND (d.current_version_id=v.id OR d.current_version_id IS NULL) AND v.status='ready'`,[version,actor.workspaceId])).rows[0];
 if(!document)throw Error('sources_not_ready');
 const rows=(await tx.query<ReadingSource>(`SELECT b.id,b.workspace_id AS "workspaceId",b.document_version_id AS "documentVersionId",coalesce(nullif(b.markdown,''),nullif(b.text,''),CASE WHEN b.formula_latex IS NOT NULL THEN '$$'||chr(10)||b.formula_latex||chr(10)||'$$' END,'') AS text,d.filename AS title,p.page_number AS page,b.block_type AS "blockType",b.heading_level AS "headingLevel",b.source_hash AS "sourceHash" FROM blocks b JOIN pages p ON p.id=b.page_id JOIN document_versions v ON v.id=b.document_version_id JOIN documents d ON d.id=v.document_id WHERE b.document_version_id=$1 AND b.workspace_id=$2 AND b.deleted_at IS NULL ORDER BY p.page_number,b.reading_order,b.id LIMIT 30001`,[version,actor.workspaceId])).rows;
 if(rows.length>30000||rows.reduce((n,s)=>n+s.text.length,0)>2400000)throw Error('material_summary_too_large');
 if(!rows.some(s=>s.text.trim()))throw Error('sources_not_ready');return rows;
}
export const sourceFingerprint=(sources:ReadingSource[])=>readingHash(sources.map(s=>[s.id,s.sourceHash,s.text,s.blockType,s.headingLevel,s.page]));
export async function readDirectory(tx:TenantTransaction,actor:CourseActor,version:string):Promise<ReadingDirectory|undefined>{
 return (await tx.query<ReadingDirectory>(`SELECT d.id,d.document_version_id AS "documentVersionId",d.fingerprint,d.chapters,d.job_id AS "jobId",CASE WHEN jsonb_array_length(d.chapters)>0 THEN 'ready' WHEN j.state IN('failed','cancelled') THEN 'failed' ELSE 'pending' END AS state,j.error_code AS "errorCode",j.resume_request_id AS "resumeRequestId" FROM course_reading_directories d LEFT JOIN course_jobs j ON j.id=d.job_id WHERE d.document_version_id=$1 AND d.workspace_id=$2 AND d.learner_id=$3`,[version,actor.workspaceId,actor.learnerId])).rows[0];
}
export async function enqueueReadingJob(tx:TenantTransaction,actor:CourseActor,input:Record<string,unknown>,key:string){
 const prior=(await tx.query<{id:string;input_hash:string}>('SELECT id,input_hash FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3',[actor.workspaceId,actor.learnerId,key])).rows[0];
 if(prior){if(prior.input_hash!==readingHash(input))throw Error('idempotency_conflict');return prior.id;}
 await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);
 const count=(await tx.query<{count:number}>("SELECT count(*)::int AS count FROM course_jobs WHERE learner_id=$1 AND state IN('queued','running') AND coalesce(input->>'mode','')<>'note-visual'",[actor.learnerId])).rows[0].count;
 if(count>=3)throw Error('course_quota_exceeded');
 const id=uuid();await tx.query("INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES($1,$2,$3,'note',$4,$5,$6)",[id,actor.workspaceId,actor.learnerId,JSON.stringify(input),readingHash(input),key]);
 await tx.query("SELECT energy_work_begin_v1('course',$1)",[id]);return id;
}
export async function ensureReadingDirectory(tx:TenantTransaction,actor:CourseActor,version:string){
 // Lock before examining either the directory or job, including concurrent browser tabs.
 await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['reading:'+actor.learnerId+':'+version]);
 const sources=await readingSources(tx,actor,version),fingerprint=sourceFingerprint(sources),prior=await readDirectory(tx,actor,version);
 if(prior?.fingerprint===fingerprint)return prior;
 const units=readingUnits(sources),starts=explicitChapterStarts(units),id=prior?.id??uuid();
 const chapters=starts.length?chaptersFromStarts(units,starts,()=>uuid()):[];
 const jobId=chapters.length?null:await enqueueReadingJob(tx,actor,{mode:'reading-directory',documentVersionId:version,directoryId:id,fingerprint},`reading:${version}:${fingerprint}`);
 await tx.query(`INSERT INTO course_reading_directories(id,workspace_id,learner_id,document_version_id,fingerprint,chapters,job_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(document_version_id,learner_id) DO UPDATE SET fingerprint=excluded.fingerprint,chapters=excluded.chapters,job_id=excluded.job_id,updated_at=now()`,[id,actor.workspaceId,actor.learnerId,version,fingerprint,JSON.stringify(chapters),jobId]);
 return (await readDirectory(tx,actor,version))!;
}
export async function loadReadingNotes(tx:TenantTransaction,actor:CourseActor,rootId:string){
 const root=(await tx.query<CourseArtifact>('SELECT id,kind,title,body,version FROM course_artifacts WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 AND kind=\'note\'',[rootId,actor.workspaceId,actor.learnerId])).rows[0];
 if(!root)throw Error('not_found');
 const notes=root.body.noteLayout==='chapters-v1'?(await tx.query<CourseArtifact>('SELECT a.id,a.title,a.body,a.version FROM course_note_chapters c JOIN course_artifacts a ON a.id=c.chapter_id WHERE c.root_id=$1 ORDER BY c.ordinal',[rootId])).rows:[root];
 const versions=[root,...notes.filter(n=>n.id!==root.id)].map(n=>({id:n.id,version:n.version}));
 const nodes=notes.flatMap(note=>(noteEditorContent(note.body).content??[]).map((node,index)=>({noteId:note.id,index,node})));
 const fingerprint=readingHash(versions);
 return {root,notes,versions,nodes,fingerprint};
}
export async function ensureReadingAlignment(tx:TenantTransaction,actor:CourseActor,directory:ReadingDirectory,rootId:string){
 await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['reading-note:'+rootId]);
 const loaded=await loadReadingNotes(tx,actor,rootId);
 if(loaded.root.body.readingDirectoryFingerprint===directory.fingerprint)return {state:'applied',noteIds:loaded.notes.map(n=>n.id),notebookIds:loaded.notes.flatMap(n=>[n.body.notebookId,...(n.body.readingAdditionalNotebookIds as string[]??[])]).filter(Boolean)};
 if(directory.state!=='ready')return {state:'waiting'};
 const versions=new Set([...((loaded.root.body.sourceVersionIds??[]) as string[]),...loaded.notes.flatMap(n=>((n.body.sources??[]) as ReadingSource[]).map(s=>s.documentVersionId))]);
 if(versions.size!==1||!versions.has(directory.documentVersionId))return {state:'unrelated'};
 // A live generator owns its published prefix until completion.
 if((await tx.query("SELECT id FROM course_jobs WHERE id=$1 AND state IN('queued','running')",[rootId])).rows.length)return {state:'waiting'};
 const fingerprint=readingHash([directory.fingerprint,loaded.fingerprint]);
 const prior=(await tx.query<{id:string}>('SELECT id FROM course_reading_alignments WHERE directory_id=$1 AND note_id=$2 AND fingerprint=$3',[directory.id,rootId,fingerprint])).rows[0];
 let jobId=prior?.id;
 if(!jobId){jobId=await enqueueReadingJob(tx,actor,{mode:'reading-alignment',directoryId:directory.id,documentVersionId:directory.documentVersionId,noteId:rootId,fingerprint,directoryFingerprint:directory.fingerprint},`reading-note:${rootId}:${directory.fingerprint}:${loaded.fingerprint}`);await tx.query('INSERT INTO course_reading_alignments(id,workspace_id,learner_id,directory_id,note_id,fingerprint,base_versions) VALUES($1,$2,$3,$4,$5,$6,$7)',[jobId,actor.workspaceId,actor.learnerId,directory.id,rootId,fingerprint,JSON.stringify(loaded.versions)]);}
 const job=(await tx.query<{state:string;errorCode?:string;resumeRequestId?:string}>(`SELECT state,error_code AS "errorCode",resume_request_id AS "resumeRequestId" FROM course_jobs WHERE id=$1`,[jobId])).rows[0];
 return {...job,jobId,noteIds:loaded.notes.map(n=>n.id),notebookIds:loaded.notes.flatMap(n=>[n.body.notebookId,...(n.body.readingAdditionalNotebookIds as string[]??[])]).filter(Boolean)};
}
export async function applyReadingAlignment(tx:TenantTransaction,actor:CourseActor,id:string){
 const alignment=(await tx.query<{note_id:string;directory_id:string;fingerprint:string;assignments:NoteAssignment[];applied:boolean}>(`SELECT a.* FROM course_reading_alignments a JOIN course_jobs j ON j.id=a.id WHERE a.id=$1 AND a.workspace_id=$2 AND a.learner_id=$3 AND j.state='complete' FOR UPDATE OF a`,[id,actor.workspaceId,actor.learnerId])).rows[0];
 if(!alignment)throw Error('version_conflict');if(alignment.applied)return {saved:true};
 await tx.query('SELECT id FROM course_artifacts WHERE id=$1 FOR UPDATE',[alignment.note_id]);
 const loaded=await loadReadingNotes(tx,actor,alignment.note_id);
 // Lock all leaves as well: edits and background adoption use the same row versions.
 await tx.query('SELECT id FROM course_artifacts WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[loaded.versions.map(n=>n.id)]);
 const current=await loadReadingNotes(tx,actor,alignment.note_id);
 const directory=(await tx.query<ReadingDirectory>('SELECT id,fingerprint,chapters,document_version_id AS "documentVersionId" FROM course_reading_directories WHERE id=$1 FOR UPDATE',[alignment.directory_id])).rows[0];
 const input=(await tx.query<{input:{directoryFingerprint:string}}>('SELECT input FROM course_jobs WHERE id=$1',[id])).rows[0].input;
 if(!directory||readingHash([directory.fingerprint,current.fingerprint])!==alignment.fingerprint||directory.fingerprint!==input.directoryFingerprint||sourceFingerprint(await readingSources(tx,actor,directory.documentVersionId))!==directory.fingerprint)throw Error('version_conflict');
 const groups=assignNoteNodes(current.nodes.map(n=>n.node),alignment.assignments,directory.chapters);
 const oldSources=new Map(current.notes.flatMap(n=>(n.body.sources??[]) as ReadingSource[]).map(s=>[s.id,s]));
 const nodeLocations=new Map(current.nodes.map(n=>[n.node,n]));
 const inherited={...current.root.body};for(const key of ['content','sources','noteLayout','summaryRootId','summaryProgress','generationUsage','originalContent','legacyVersion','readingNodeMap','readingLegacyNotes','readingNotebooks','readingAdditionalNotebookIds','readingAlignmentId','readingDirectoryId','readingDirectoryFingerprint','readingChapterId'])delete inherited[key];
 await tx.query('DELETE FROM course_note_chapters WHERE root_id=$1',[current.root.id]);
 let ordinal=0;const nodeMap:Array<{noteId:string;index:number;chapterId:string;readingChapterId:string}>=[];
 for(const chapter of directory.chapters){
  const nodes=groups.get(chapter.id)!;if(!nodes.length)continue;
  const bodyFor=(content:NoteNode[])=>({...inherited,noteRole:'material-summary-chapter',summaryRootId:current.root.id,readingChapterId:chapter.id,readingDirectoryId:directory.id,content:{type:'doc',content},sources:[...oldSources.values()].filter(source=>{const ids=new Set<string>();const visit=(node:NoteNode)=>{if(node.type==='sourceCitation')ids.add(String(node.attrs?.id));node.content?.forEach(visit);};content.forEach(visit);return ids.has(source.id);})});
  for(const content of noteChapterPages(nodes,n=>Buffer.byteLength(JSON.stringify(bodyFor(n))))){
   const chapterId=uuid(),body:Record<string,unknown>=bodyFor(content);
   const owners=new Set(content.map(node=>nodeLocations.get(node)!.noteId));
   const notebooks=[...new Set(current.notes.filter(n=>owners.has(n.id)).flatMap(n=>[n.body.notebookId,...(n.body.readingAdditionalNotebookIds as string[]??[])]).filter((id):id is string=>typeof id==='string'))];
   if(notebooks.length){body.notebookId=notebooks[0];body.readingAdditionalNotebookIds=notebooks.slice(1);}else delete body.notebookId;
   if(Buffer.byteLength(JSON.stringify(body))>NOTE_CHAPTER_BYTES)throw Error('note_block_too_large');
   await tx.query("INSERT INTO course_artifacts(id,workspace_id,learner_id,kind,title,body) VALUES($1,$2,$3,'note',$4,$5)",[chapterId,actor.workspaceId,actor.learnerId,chapter.title,JSON.stringify(body)]);
   await tx.query('INSERT INTO course_note_chapters(root_id,chapter_id,workspace_id,learner_id,ordinal,topic) VALUES($1,$2,$3,$4,$5,$6)',[current.root.id,chapterId,actor.workspaceId,actor.learnerId,ordinal++,chapter.id]);
   for(const node of content){const original=nodeLocations.get(node)!;nodeMap.push({noteId:original.noteId,index:original.index,chapterId,readingChapterId:chapter.id});}
  }
 }
 // Existing leaves remain accessible through historical links; their versions and notebook IDs are untouched.
 const body={...inherited,legacyVersion:current.root.version,noteLayout:'chapters-v1',readingDirectoryId:directory.id,readingDirectoryFingerprint:directory.fingerprint,readingAlignmentId:id,readingNodeMap:[...new Map([...nodeMap].reverse().map(n=>[n.noteId,n])).values()],readingLegacyNotes:current.versions,readingNotebooks:[...new Set(current.notes.map(n=>n.body.notebookId).filter(Boolean))],sources:[],content:{type:'doc',content:[]}};
 await tx.query('UPDATE course_artifacts SET body=$2,version=version+1,updated_at=now() WHERE id=$1',[current.root.id,JSON.stringify(body)]);
 await tx.query('UPDATE course_reading_alignments SET applied=true WHERE id=$1',[id]);return {saved:true};
}
export async function readingChapterRoute(request:Request,runtime:PostgresRuntime,actor:CourseActor,resource:string){
 const parts=resource.split('/'),version=parts[1],chapterId=parts[3];
 if(!/^[0-9a-f-]{36}$/i.test(version??'')||parts[2]!=='chapters'||parts.length>4)throw Error('invalid_request');
 return runtime.withTenant(actor,async tx=>{
  const sources=await readingSources(tx,actor,version);
  let directory=request.method==='POST'?await ensureReadingDirectory(tx,actor,version):await readDirectory(tx,actor,version);
  if(directory&&directory.fingerprint!==sourceFingerprint(sources))directory=undefined;
  if(chapterId){const chapter=directory?.chapters.find(c=>c.id===chapterId);if(!chapter||request.method!=='GET')throw Error('not_found');const document=(await tx.query<{mimeType:string}>('SELECT d.mime_type AS "mimeType" FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$2 AND d.deleted_at IS NULL',[version,actor.workspaceId])).rows[0];return {learnerId:actor.learnerId,chapter,sources:chapterSources(sources,chapter),sourceFormat:document?.mimeType==='text/plain'?'plain':'markdown'};}
  if(request.method==='POST'){
   const body=JSON.parse((await readCourseBody(request,4096)).toString('utf8')||'{}');
   if(body.apply){if(!/^[0-9a-f-]{36}$/i.test(body.apply))throw Error('invalid_request');return {...await applyReadingAlignment(tx,actor,body.apply),learnerId:actor.learnerId};}
   const alignment=directory&&typeof body.noteId==='string'&&/^[0-9a-f-]{36}$/i.test(body.noteId)?await ensureReadingAlignment(tx,actor,directory,body.noteId):undefined;
   return {learnerId:actor.learnerId,directory,alignment};
  }
  if(request.method!=='GET')throw Error('invalid_request');return {learnerId:actor.learnerId,directory};
 });
}
