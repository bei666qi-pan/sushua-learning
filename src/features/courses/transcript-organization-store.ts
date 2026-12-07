import {CLASSROOM_RECOVERY_AVAILABLE_SQL} from './classroom-recovery';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {isEnergyUnlimited} from '@/features/energy/server';
import {ownProgressiveCourse} from './progressive-store';
import type {CourseActor} from './store';
import type {NoteNode} from './model';
import {noteSectionTitle,closeWindows,type NoteSection} from './progressive-model';
import {assertTranscriptOrganizationCurrent,transcriptOrganizationSnapshot,liveTranscriptOrganizationSnapshot,type TranscriptOrganizationSection,type TranscriptOrganizationSlice,type TranscriptOrganizationSnapshot} from './transcript-organization-model';
import type {TranscriptEdit,TranscriptOrganizationView} from './transcript-organization-contract';
import {classroomTranscriptText} from '@/features/audio/asr-text';
type Section=TranscriptOrganizationSection&{state:string;note:NoteSection['note']};
export type EditRow={id:string;jobId:string;sectionId:string|null;state:string;error?:string;content?:NoteNode;snapshot:TranscriptOrganizationSnapshot;baseAppliedId:string|null;requestedRange?:{startMs:number;endMs:number}};
async function sources(tx:TenantTransaction,a:CourseActor,sessionId:string){
 const session=(await tx.query<{state:string;kind:string;canRecover:boolean}>(`SELECT s.state,s.kind,(${CLASSROOM_RECOVERY_AVAILABLE_SQL}) AS "canRecover" FROM course_sessions s WHERE s.id=$1 AND s.workspace_id=$2 AND s.learner_id=$3 FOR SHARE`,[sessionId,a.workspaceId,a.learnerId])).rows[0];if(!session)throw Error('not_found');
 const sections=(await tx.query<Section>(`SELECT s.id,s.session_id AS "sessionId",s.ordinal,s.start_ms AS "startMs",s.end_ms AS "endMs",s.sequences,s.state,CASE WHEN n.id IS NOT NULL THEN jsonb_build_object('body',n.body) END AS note FROM course_note_sections s LEFT JOIN course_artifacts n ON n.id=s.note_id WHERE s.session_id=$1 ORDER BY s.ordinal`,[sessionId])).rows;
 const slices=(await tx.query<TranscriptOrganizationSlice>('SELECT sequence,start_ms AS "startMs",end_ms AS "endMs",text_content AS text,state FROM course_session_slices WHERE session_id=$1 ORDER BY sequence',[sessionId])).rows;
 const bySequence=new Map(slices.map(s=>[s.sequence,s]));
 const snapshots=new Map<string,TranscriptOrganizationSnapshot>();
 const organizable=new Set<string>();
 for(const section of sections){try{
  const snapshot=transcriptOrganizationSnapshot(section,section.sequences.flatMap(n=>bySequence.has(n)?[bySequence.get(n)!]:[]));
  snapshots.set(section.id,snapshot);
  if(session.kind!=='classroom'||snapshot.slices.some(slice=>classroomTranscriptText(slice.text)))organizable.add(section.id);
 }catch{}}
 return {sections,snapshots,slices,organizable,cancelled:session.state==='cancelled',source:{...session,transcriptCount:slices.filter(slice=>slice.state==='ready'&&(session.kind==='classroom'?classroomTranscriptText(slice.text):slice.text.trim())).length}};
}
function currentSnapshot(source:Awaited<ReturnType<typeof sources>>,edit:EditRow){
 if(edit.snapshot.kind!=='live')return source.snapshots.get(edit.sectionId!);
 const {sessionId,startMs,endMs}=edit.snapshot.section;
 try{return liveTranscriptOrganizationSnapshot(sessionId,startMs,endMs,source.slices.filter(slice=>slice.startMs>=startMs&&slice.endMs<=endMs));}catch{return undefined;}
}
async function applyEdit(tx:TenantTransaction,a:CourseActor,sessionId:string,edit:EditRow){
 const source=await sources(tx,a,sessionId),snapshot=currentSnapshot(source,edit);if(!snapshot||source.cancelled)throw Error('version_conflict');
 const target=[edit.sectionId,sessionId,edit.snapshot.section.id];
 const current=(await tx.query<{id:string}>("SELECT id FROM course_transcript_edits WHERE (section_id=$1 OR ($1::uuid IS NULL AND session_id=$2 AND range_key=$3)) AND state='applied'",target)).rows[0];
 if(edit.snapshot.kind==='live'){
  if(snapshot.fingerprint!==edit.snapshot.fingerprint||edit.baseAppliedId!==(current?.id??null))throw Error('version_conflict');
 }else assertTranscriptOrganizationCurrent(edit.snapshot,snapshot.section,snapshot.slices,edit.baseAppliedId,current?.id??null);
 await tx.query("UPDATE course_transcript_edits SET state='superseded',updated_at=now() WHERE (section_id=$1 OR ($1::uuid IS NULL AND session_id=$2 AND range_key=$3)) AND state='applied'",target);
 await tx.query("UPDATE course_transcript_edits SET state='applied',updated_at=now() WHERE id=$1",[edit.id]);
}
export async function publishTranscriptOrganization(tx:TenantTransaction,a:CourseActor,sessionId:string,id:string,content:NoteNode,receipt:unknown){
 const edit=(await tx.query<EditRow>('SELECT id,section_id AS "sectionId",state,snapshot,base_applied_id AS "baseAppliedId" FROM course_transcript_edits WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!edit||!['queued','generating'].includes(edit.state))throw Error('job_cancelled');
 await applyEdit(tx,a,sessionId,edit);
 await tx.query('UPDATE course_transcript_edits SET content=$2,error=NULL,receipt=$3,updated_at=now() WHERE id=$1',[id,JSON.stringify(content),JSON.stringify(receipt)]);
}
export function createTranscriptOrganizationStore(runtime:PostgresRuntime){
 const read=async(a:CourseActor,sessionId:string):Promise<TranscriptOrganizationView>=>runtime.withTenant(a,async tx=>{
  await ownProgressiveCourse(tx,a);const source=await sources(tx,a,sessionId);
  const edits=(await tx.query<EditRow>(`SELECT e.id,e.job_id AS "jobId",e.section_id AS "sectionId",CASE WHEN e.state IN('queued','generating') AND j.state IN('failed','cancelled') THEN 'failed' ELSE e.state END AS state,coalesce(e.error,CASE WHEN j.state='failed' THEN j.error END) AS error,e.content,e.snapshot,e.base_applied_id AS "baseAppliedId",j.input->'liveTranscriptRange' AS "requestedRange" FROM course_transcript_edits e JOIN course_jobs j ON j.id=e.job_id WHERE e.session_id=$1 AND e.workspace_id=$2 AND e.learner_id=$3 ORDER BY e.created_at DESC,e.id DESC`,[sessionId,a.workspaceId,a.learnerId])).rows;
  const project=(e:EditRow):TranscriptEdit=>({id:e.id,jobId:e.jobId,sectionId:e.sectionId??e.snapshot.section.id,state:e.state,error:e.error,content:e.content,current:currentSnapshot(source,e)?.fingerprint===e.snapshot.fingerprint});
  return {learnerId:a.learnerId,source:source.source,sections:source.sections.map(s=>{const applied=edits.find(e=>e.sectionId===s.id&&e.state==='applied'&&source.snapshots.get(s.id)?.fingerprint===e.snapshot.fingerprint);return {id:s.id,ordinal:s.ordinal,title:noteSectionTitle(s as unknown as NoteSection,`小节 ${s.ordinal+1}`),startMs:s.startMs,endMs:s.endMs,sequences:s.sequences,available:source.organizable.has(s.id)&&!source.cancelled,...(applied?{applied:project(applied)}:{})};}),ranges:edits.filter(e=>e.snapshot.kind==='live'&&!['superseded','discarded'].includes(e.state)).map(e=>({...project(e),startMs:e.snapshot.section.startMs,endMs:e.snapshot.section.endMs,requestedRange:e.requestedRange})),edits:edits.filter(e=>!['applied','superseded','discarded'].includes(e.state)).map(project),running:edits.some(e=>['queued','generating'].includes(e.state))};
 });
 const create=async(a:CourseActor,sessionId:string,sectionIds:string[],key:string,range?:{startMs:number;endMs:number})=>runtime.withTenant(a,async tx=>{
  await ownProgressiveCourse(tx,a);await requireSiteOrTaskConsent(tx,a.learnerId,undefined);
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-budget:'+a.learnerId]);
  let ids=range?[`live:${range.startMs}:${range.endMs}`]:[...new Set(sectionIds)].sort();
  const hash=createHash('sha256').update(JSON.stringify({sessionId,ids})).digest('hex');
  const prior=(await tx.query<{id:string;input_hash:string;input:{mode?:string}}>('SELECT id,input_hash,input FROM course_jobs WHERE workspace_id=$1 AND learner_id=$2 AND request_key=$3',[a.workspaceId,a.learnerId,key])).rows[0];
  if(prior){if(prior.input_hash!==hash||prior.input.mode!=='transcript-organize')throw Error('idempotency_conflict');return {id:prior.id};}
  const source=await sources(tx,a,sessionId);
  if(range){
   if(source.source.kind!=='classroom')throw Error('invalid_request');
   const slices=source.slices.filter(slice=>slice.startMs>=range.startMs&&slice.endMs<=range.endMs).sort((left,right)=>left.startMs-right.startMs);
   liveTranscriptOrganizationSnapshot(sessionId,range.startMs,range.endMs,slices);
   ids=closeWindows(slices.map((slice,index)=>({...slice,sequence:index})),true).flatMap(window=>{
    const batch=window.sequences.map(index=>slices[index]);
    if(!batch.some(slice=>classroomTranscriptText(slice.text)))return [];
    const snapshot=liveTranscriptOrganizationSnapshot(sessionId,window.startMs,window.endMs,batch);
    source.snapshots.set(snapshot.section.id,snapshot);
    if(snapshot.slices.some(slice=>classroomTranscriptText(slice.text)))source.organizable.add(snapshot.section.id);
    return snapshot.section.id;
   });
  }
  if(source.cancelled||!ids.length||ids.some(id=>!source.organizable.has(id)))throw Error('sources_not_ready');
  const target=[range?[]:ids,sessionId,range?ids:[]];
  const active=(await tx.query("SELECT e.id FROM course_transcript_edits e JOIN course_jobs j ON j.id=e.job_id WHERE (e.section_id=ANY($1::uuid[]) OR (e.session_id=$2 AND e.range_key=ANY($3::text[]))) AND j.state IN('queued','running')",target)).rows;if(active.length)throw Error('transcript_organization_running');
  const uncertain=(await tx.query("SELECT e.id FROM course_transcript_edits e JOIN course_jobs j ON j.id=e.job_id WHERE (e.section_id=ANY($1::uuid[]) OR (e.session_id=$2 AND e.range_key=ANY($3::text[]))) AND j.note_checkpoint->('transcript:'||e.id::text)->>'state'='sent'",target)).rows;
  if(uncertain.length)throw Error('teacher_generation_uncertain');
  const count=(await tx.query<{total:number;active:number}>("SELECT count(*)::int AS total,count(*) FILTER(WHERE state IN('queued','running'))::int AS active FROM course_jobs WHERE learner_id=$1 AND coalesce(input->>'mode','')<>'note-visual' AND created_at>=date_trunc('day',now())",[a.learnerId])).rows[0];
  if((!await isEnergyUnlimited(tx)&&count.total>=30)||count.active>=3)throw Error('course_quota_exceeded');
  const id=uuidv7();await tx.query("INSERT INTO course_jobs(id,workspace_id,learner_id,kind,input,input_hash,request_key) VALUES($1,$2,$3,'note',$4,$5,$6)",[id,a.workspaceId,a.learnerId,JSON.stringify({mode:'transcript-organize',sessionId,sectionIds:range?[]:ids,...(range?{liveTranscriptRange:range}:{})}),hash,key]);
  for(const sectionId of ids){
   const applied=(await tx.query<{id:string}>("SELECT id FROM course_transcript_edits WHERE (section_id=$1 OR ($1::uuid IS NULL AND session_id=$2 AND range_key=$3)) AND state='applied'",[range?null:sectionId,sessionId,sectionId])).rows[0];
   const snapshot=source.snapshots.get(sectionId)!;
   if(source.source.kind==='classroom')snapshot.inputTexts=snapshot.slices.map(slice=>classroomTranscriptText(slice.text)).filter(Boolean);
   await tx.query('INSERT INTO course_transcript_edits(id,job_id,section_id,workspace_id,learner_id,snapshot,base_applied_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[uuidv7(),id,range?null:sectionId,a.workspaceId,a.learnerId,JSON.stringify(snapshot),applied?.id??null]);
  }
  await tx.query("SELECT energy_work_begin_v1('course',$1)",[id]);return {id};
 });
 const decide=async(a:CourseActor,sessionId:string,id:string,action:'apply'|'discard')=>runtime.withTenant(a,async tx=>{
  await ownProgressiveCourse(tx,a);
  // One lock orders concurrent adoptions; source writers also lock the session.
  if(!(await tx.query('SELECT id FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[sessionId,a.workspaceId,a.learnerId])).rows.length)throw Error('not_found');
  const edit=(await tx.query<EditRow>('SELECT e.id,e.section_id AS "sectionId",e.state,e.content,e.snapshot,e.base_applied_id AS "baseAppliedId" FROM course_transcript_edits e JOIN course_note_sections s ON s.id=e.section_id WHERE e.id=$1 AND s.session_id=$2 AND e.workspace_id=$3 AND e.learner_id=$4 FOR UPDATE OF e',[id,sessionId,a.workspaceId,a.learnerId])).rows[0];if(!edit)throw Error('not_found');
  if(action==='discard'){if(edit.state==='discarded')return {saved:true};if(edit.state!=='pending')throw Error('version_conflict');await tx.query("UPDATE course_transcript_edits SET state='discarded',updated_at=now() WHERE id=$1",[id]);return {saved:true};}
  if(edit.state==='applied')return {saved:true};if(edit.state!=='pending'||!edit.content)throw Error('version_conflict');
  await applyEdit(tx,a,sessionId,edit);return {saved:true};
 });
 const reconcile=async(a:CourseActor,sessionId:string)=>runtime.withTenant(a,async tx=>{
  await ownProgressiveCourse(tx,a);
  if(!(await tx.query('SELECT id FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[sessionId,a.workspaceId,a.learnerId])).rows.length)throw Error('not_found');
  const pending=(await tx.query<EditRow>(`SELECT e.id,e.section_id AS "sectionId",e.state,e.content,e.snapshot,e.base_applied_id AS "baseAppliedId" FROM course_transcript_edits e JOIN course_note_sections s ON s.id=e.section_id WHERE s.session_id=$1 AND e.workspace_id=$2 AND e.learner_id=$3 AND e.state='pending' ORDER BY e.created_at,e.id FOR UPDATE OF e`,[sessionId,a.workspaceId,a.learnerId])).rows;
  for(const edit of pending){try{if(!edit.content)throw Error('version_conflict');await applyEdit(tx,a,sessionId,edit);}catch(error){if(!(error instanceof Error)||error.message!=='version_conflict')throw error;await tx.query("UPDATE course_transcript_edits SET state='failed',error='原文已更新，请重新整理。',updated_at=now() WHERE id=$1",[edit.id]);}}
  return {saved:true};
 });
 return {read,create,decide,reconcile};
}
