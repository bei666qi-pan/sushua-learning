import {v7 as uuid} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {isEnergyUnlimited} from '@/features/energy/server';
import {readDirectory,readingSources,readingHash,sourceFingerprint} from './reading-chapter-store';
import {chapterSources,type ReadingSource,type ReadingChapter} from './reading-chapter-model';
import {documentOrganizationParts} from './document-organization-model';
import type {CourseActor} from './store';
import type {NoteNode} from './model';
import type {DocumentOrganizationView} from './document-organization-contract';
export type DocumentEditSnapshot={directoryId:string;directoryFingerprint:string;chapter:ReadingChapter;sources:ReadingSource[];fingerprint:string};
export type DocumentEditRow={id:string;jobId:string;state:string;error?:string;content?:NoteNode;snapshot:DocumentEditSnapshot;baseAppliedId:string|null;uncertain:boolean};
export async function documentEditSource(tx:TenantTransaction,a:CourseActor,version:string,chapterId:string):Promise<DocumentEditSnapshot>{
 const all=await readingSources(tx,a,version),directory=await readDirectory(tx,a,version),chapter=directory?.chapters.find(c=>c.id===chapterId);
 if(!directory||directory.state!=='ready'||!chapter||directory.fingerprint!==sourceFingerprint(all))throw Error('sources_not_ready');
 const sources=chapterSources(all,chapter),data={directoryId:directory.id,directoryFingerprint:directory.fingerprint,chapter,sources};
 return {...data,fingerprint:readingHash(data)};
}
export async function documentEdits(tx:TenantTransaction,a:CourseActor,version:string,chapterId:string){
 return (await tx.query<DocumentEditRow>(`SELECT e.id,e.job_id AS "jobId",CASE WHEN e.state IN('queued','generating') AND j.state IN('failed','cancelled') THEN 'failed' ELSE e.state END AS state,coalesce(e.error,j.error) AS error,e.content,e.snapshot,e.base_applied_id AS "baseAppliedId",EXISTS(SELECT 1 FROM jsonb_each(coalesce(j.note_checkpoint,'{}')) v WHERE v.value->>'state'='sent') AND j.state NOT IN('queued','running') AS uncertain FROM course_document_edits e JOIN course_jobs j ON j.id=e.job_id WHERE e.document_version_id=$1 AND e.chapter_id=$2 AND e.workspace_id=$3 AND e.learner_id=$4 ORDER BY e.created_at DESC,e.id DESC`,[version,chapterId,a.workspaceId,a.learnerId])).rows;
}
export function createDocumentOrganizationStore(runtime:PostgresRuntime){
 return {
  read:(a:CourseActor,version:string,chapterId:string):Promise<DocumentOrganizationView>=>runtime.withTenant(a,async tx=>{
   const source=await documentEditSource(tx,a,version,chapterId),edits=await documentEdits(tx,a,version,chapterId);
   const applied=edits.find(e=>e.state==='applied'&&e.snapshot.fingerprint===source.fingerprint),latest=edits[0];
   return {learnerId:a.learnerId,chapterId,...(applied?.content?{applied:{id:applied.id,content:applied.content}}:{}),...(latest?{task:{id:latest.jobId,state:latest.state,error:latest.error,uncertain:latest.uncertain}}:{})};
  }),
  create:(a:CourseActor,version:string,chapterId:string,key:string)=>runtime.withTenant(a,async tx=>{
   await requireSiteOrTaskConsent(tx,a.learnerId,undefined);
   await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-budget:'+a.learnerId]);
   const source=await documentEditSource(tx,a,version,chapterId),input={mode:'document-organize',documentVersionId:version,chapterId},hash=readingHash(input);
   const prior=(await tx.query<{id:string;input_hash:string}>('SELECT id,input_hash FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3',[a.workspaceId,a.learnerId,key])).rows[0];
   if(prior){if(prior.input_hash!==hash)throw Error('idempotency_conflict');return {id:prior.id};}
   const edits=await documentEdits(tx,a,version,chapterId);
   if(edits.some(e=>['queued','generating'].includes(e.state)))throw Error('document_organization_running');
   if(edits.some(e=>e.uncertain))throw Error('teacher_generation_uncertain');
   documentOrganizationParts(source.sources);
   const count=(await tx.query<{total:number;active:number}>("SELECT count(*) FILTER(WHERE created_at>=date_trunc('day',now()))::int AS total,count(*) FILTER(WHERE state IN('queued','running'))::int AS active FROM course_jobs WHERE learner_id=$1 AND coalesce(input->>'mode','')<>'note-visual' AND (created_at>=date_trunc('day',now()) OR state IN('queued','running'))",[a.learnerId])).rows[0];
   if((!await isEnergyUnlimited(tx)&&count.total>=30)||count.active>=3)throw Error('course_quota_exceeded');
   const id=uuid();await tx.query("INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES($1,$2,$3,'note',$4,$5,$6)",[id,a.workspaceId,a.learnerId,JSON.stringify(input),hash,key]);
   await tx.query('INSERT INTO course_document_edits(id,job_id,workspace_id,learner_id,document_version_id,directory_id,chapter_id,snapshot,base_applied_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[uuid(),id,a.workspaceId,a.learnerId,version,source.directoryId,chapterId,JSON.stringify(source),edits.find(e=>e.state==='applied')?.id??null]);
   await tx.query("SELECT energy_work_begin_v1('course',$1)",[id]);return {id};
  }),
 };
}
export async function publishDocumentOrganization(tx:TenantTransaction,a:CourseActor,jobId:string,content:NoteNode){
 const edit=(await tx.query<DocumentEditRow>('SELECT id,state,snapshot,base_applied_id AS "baseAppliedId" FROM course_document_edits WHERE job_id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[jobId,a.workspaceId,a.learnerId])).rows[0];
 if(!edit||!['queued','generating'].includes(edit.state))throw Error('job_cancelled');
 await tx.query('SELECT id FROM course_reading_directories WHERE id=$1 FOR UPDATE',[edit.snapshot.directoryId]);
 const version=edit.snapshot.sources[0].documentVersionId;
 await tx.query('SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 FOR SHARE OF v,d',[version]);
 const current=await documentEditSource(tx,a,version,edit.snapshot.chapter.id);
 const applied=(await tx.query<{id:string}>("SELECT id FROM course_document_edits WHERE directory_id=$1 AND chapter_id=$2 AND state='applied'",[current.directoryId,current.chapter.id])).rows[0];
 if(current.fingerprint!==edit.snapshot.fingerprint||(applied?.id??null)!==edit.baseAppliedId)throw Error('version_conflict');
 await tx.query("UPDATE course_document_edits SET state='superseded',updated_at=now() WHERE directory_id=$1 AND chapter_id=$2 AND state='applied'",[current.directoryId,current.chapter.id]);
 await tx.query("UPDATE course_document_edits SET state='applied',content=$2,error=NULL,updated_at=now() WHERE id=$1",[edit.id,JSON.stringify(content)]);
}
