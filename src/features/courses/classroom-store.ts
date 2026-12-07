import {classroomTranscriptText} from '@/features/audio/asr-text';
import {startSectionNote} from './manual-section-note';
import {CLASSROOM_ORGANIZE_AVAILABLE_SQL,CLASSROOM_RECOVERY_AVAILABLE_SQL} from './classroom-recovery';
import {ACTIVE_COURSE_SESSION_SQL} from './session-admission';
import {isEnergyUnlimited} from '@/features/energy/server';
import {queueRecordingUpload} from './recording-upload';
import {queueLiveSummaries} from './live-summaries';
import {queueLiveQuestions} from './live-question-store';
import {createHash} from 'node:crypto';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime,TenantTransaction} from '@/db/postgres/runtime';
import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';
import {DEFAULT_NOTE_SETTINGS,parseNoteSettings} from './progressive-model';
import {classroomTitle,validateRecordingManifest,type ClassroomRecord,type MaterialReference,type RecordingManifest} from './classroom-model';
import {validNotebookCards} from './notebook-model';

const columns=`r.id,r.workspace_id AS "workspaceId",r.learner_id AS "learnerId",r.course_id AS "courseId",c.title AS "courseTitle",s.title,s.state,s.duration_ms AS "durationMs",r.created_at AS "createdAt",r.summary,s.marks,r.audio_duration_ms AS "audioDurationMs",(r.final_manifest->>'durationMs')::int AS "clockDurationMs",r.upload_complete AS "uploadComplete",(${CLASSROOM_RECOVERY_AVAILABLE_SQL}) AS "canRecover",(${CLASSROOM_ORGANIZE_AVAILABLE_SQL}) AS "canOrganize",(s.lesson_archived_at IS NOT NULL) AS "lessonArchived",s.lesson_pinned_at AS "lessonPinnedAt"`;
async function target(tx:TenantTransaction,learnerId:string,id:string,allowArchived=false){
 if(!(await tx.query('SELECT id FROM workspaces WHERE id=$1 AND created_by_learner_id=$2 AND deleted_at IS NULL AND ($3::boolean OR course_archived_at IS NULL) AND NOT classroom_storage FOR SHARE',[id,learnerId,allowArchived])).rows.length)throw Error('not_found');
}
export function createClassroomStore(runtime:PostgresRuntime){
 const store={
  async list(learnerId:string,courseId?:string|null,cursor?:string,keyword=''){return runtime.withTenant({learnerId},async tx=>{
   if(courseId)await target(tx,learnerId,courseId,true);
   return (await tx.query<ClassroomRecord>(`SELECT ${columns} FROM classroom_records r JOIN course_sessions s ON s.id=r.id LEFT JOIN workspaces c ON c.id=r.course_id WHERE r.learner_id=$1 AND ($2::boolean OR r.course_id IS NOT DISTINCT FROM $3::uuid) AND ($4::uuid IS NULL OR (coalesce(s.lesson_pinned_at,'-infinity'::timestamptz),r.created_at,r.id)<(SELECT coalesce(cs.lesson_pinned_at,'-infinity'::timestamptz),cr.created_at,cr.id FROM classroom_records cr JOIN course_sessions cs ON cs.id=cr.id WHERE cr.id=$4 AND cr.learner_id=$1)) AND ($5='' OR strpos(lower(s.title),lower($5))>0) ORDER BY coalesce(s.lesson_pinned_at,'-infinity'::timestamptz) DESC,r.created_at DESC,r.id DESC LIMIT 100`,[learnerId,courseId===undefined,courseId??null,cursor??null,keyword])).rows;
  });},
  async read(learnerId:string,id:string){return runtime.withTenant({learnerId},async tx=>{
   const row=(await tx.query<ClassroomRecord>(`SELECT ${columns} FROM classroom_records r JOIN course_sessions s ON s.id=r.id LEFT JOIN workspaces c ON c.id=r.course_id WHERE r.id=$1 AND r.learner_id=$2`,[id,learnerId])).rows[0];
   if(!row)throw Error('not_found');return row;
  });},
  async create(learnerId:string,input:{id:string;title?:string;courseId?:string|null;settings?:unknown;materials?:MaterialReference[];notebookId:string}){
   const title=classroomTitle(input.title??''),settings=input.settings?parseNoteSettings(input.settings):DEFAULT_NOTE_SETTINGS;
   const materials=input.materials??[];
   if(materials.length>9||materials.some(m=>!m||!uuid(m.workspaceId)||!uuid(m.documentVersionId)))throw Error('invalid_request');
   // Store the supplied title rather than a freshly computed date in the replay hash.
   const hash=createHash('sha256').update(JSON.stringify({id:input.id,title:input.title??'',courseId:input.courseId??null,settings,materials,notebookId:input.notebookId})).digest('hex');
   await runtime.withTenant({learnerId},async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-data:'+learnerId]);
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['classroom:'+input.id]);
    const prior=(await tx.query<{creation_hash:string}>('SELECT creation_hash FROM classroom_records WHERE id=$1 AND learner_id=$2',[input.id,learnerId])).rows[0];
    if(prior){if(prior.creation_hash!==hash)throw Error('idempotency_conflict');return;}
    await requireSiteOrTaskConsent(tx,learnerId,undefined);
    if(input.courseId)await target(tx,learnerId,input.courseId);
    for(const material of materials){
     await target(tx,learnerId,material.workspaceId);
     if(!(await tx.query('SELECT v.id FROM document_versions v JOIN documents d ON d.id=v.document_id WHERE v.id=$1 AND v.workspace_id=$2 AND d.deleted_at IS NULL AND (d.current_version_id=v.id OR d.current_version_id IS NULL)',[material.documentVersionId,material.workspaceId])).rows.length)throw Error('not_found');
    }
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['course-budget:'+learnerId]);
    const count=(await tx.query<{active:number;daily:number}>(`SELECT count(*) FILTER(WHERE ${ACTIVE_COURSE_SESSION_SQL})::int AS active,count(*) FILTER(WHERE s.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')::int AS daily FROM course_sessions s WHERE s.learner_id=$1`,[learnerId])).rows[0];
    if(count.active>=3||(!await isEnergyUnlimited(tx)&&count.daily>=30))throw Error('course_quota_exceeded');
    const workspaceId=uuidv7();
    await tx.query("INSERT INTO workspaces(id,slug,title,created_by_learner_id,visibility,classroom_storage) VALUES($1,$2,$3,$4,'private',true)",[workspaceId,'classroom-'+input.id,title,learnerId]);
    await tx.query("INSERT INTO workspace_members(workspace_id,learner_id,role) VALUES($1,$2,'owner')",[workspaceId,learnerId]);
    await tx.query('INSERT INTO course_notebooks(id,workspace_id,learner_id) VALUES($1,$2,$3)',[input.notebookId,workspaceId,learnerId]);
    await tx.query("INSERT INTO course_sessions(id,workspace_id,learner_id,title,kind,settings,input_hash,notebook_id,learning_checks_requested) VALUES($1,$2,$3,$4,'classroom',$5,$6,$7,false)",[input.id,workspaceId,learnerId,title,JSON.stringify(settings),hash,input.notebookId]);
    await tx.query('INSERT INTO classroom_records(id,workspace_id,learner_id,course_id,creation_hash,materials) VALUES($1,$2,$3,$4,$5,$6)',[input.id,workspaceId,learnerId,input.courseId??null,hash,JSON.stringify(materials)]);
   });return store.read(learnerId,input.id);
  },
  async assign(learnerId:string,id:string,courseId:string|null){
   await runtime.withTenant({learnerId},async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-data:'+learnerId]);
    if(courseId)await target(tx,learnerId,courseId);
    if(!(await tx.query('UPDATE classroom_records SET course_id=$3 WHERE id=$1 AND learner_id=$2 RETURNING id',[id,learnerId,courseId])).rows.length)throw Error('not_found');
   });return store.read(learnerId,id);
  },
  async recover(learnerId:string,id:string){
   const record=await store.read(learnerId,id);
   await runtime.withTenant({learnerId,workspaceId:record.workspaceId},async tx=>{
    await requireSiteOrTaskConsent(tx,learnerId,undefined);
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-data:'+learnerId]);
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['recording-budget:'+learnerId]);
    await tx.query('SELECT id FROM classroom_records WHERE id=$1 AND learner_id=$2 FOR UPDATE',[id,learnerId]);
    const session=(await tx.query<{state:string;available:boolean}>(`SELECT s.state,(${CLASSROOM_RECOVERY_AVAILABLE_SQL}) AS available FROM course_sessions s WHERE s.id=$1 AND s.learner_id=$2 FOR UPDATE`,[id,learnerId])).rows[0];
    if(!session||session.state==='cancelled')throw Error('not_found');
    const existing=(await tx.query("SELECT id FROM course_work_items WHERE session_id=$1 AND item_key='finalize'",[id])).rows[0];
    if(existing)return; // Retry a lost response without replacing any paid checkpoint.
    if(!session.available)throw Error('recording_active');
    // The existing finalizer can deliver saved text without claiming the audio
    // inventory is complete. A later real manifest replaces this source revision.
    await tx.query(`INSERT INTO course_work_items(workspace_id,learner_id,session_id,kind,item_key,input,checkpoint)
     VALUES($1,$2,$3,'finalize','finalize',$4,$5)`,[record.workspaceId,learnerId,id,
     JSON.stringify({recordingUploadProtocol:5,uploadRevision:'transcript-recovery',transcriptRecovery:true}),
     JSON.stringify({audioDurationMs:0,recordingSource:{durationMs:0,partial:true}})]);
    await tx.query("UPDATE course_sessions SET state='finishing',revision=revision+1,updated_at=now() WHERE id=$1",[id]);
   });return store.read(learnerId,id);
  },
  async organize(learnerId:string,id:string){
   const record=await store.read(learnerId,id),actor={learnerId,workspaceId:record.workspaceId};
   const retrySections=await runtime.withTenant(actor,async tx=>{
    await requireSiteOrTaskConsent(tx,learnerId,undefined);
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-data:'+learnerId]);
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['recording-budget:'+learnerId]);
    await tx.query('SELECT id FROM classroom_records WHERE id=$1 AND learner_id=$2 FOR UPDATE',[id,learnerId]);
    const session=(await tx.query<{state:string;available:boolean}>(`SELECT s.state,(${CLASSROOM_ORGANIZE_AVAILABLE_SQL}) AS available FROM course_sessions s JOIN classroom_records r ON r.id=s.id WHERE s.id=$1 AND s.learner_id=$2 FOR UPDATE OF s`,[id,learnerId])).rows[0];
    if(!session||session.state==='cancelled')throw Error('not_found');
    const work=(await tx.query<{state:string;input:{transcribeRecording?:boolean};checkpoint:{recognitions?:Array<{status:string}>}}>("SELECT state,input,checkpoint FROM course_work_items WHERE session_id=$1 AND item_key='finalize' FOR UPDATE",[id])).rows[0];
    if(work?.checkpoint.recognitions?.some(receipt=>['sent','unknown'].includes(receipt.status)))throw Error('asr_outcome_unknown');
    if(work&&(['queued','running'].includes(work.state)||work.input.transcribeRecording&&work.state==='complete'))return [];
    if(!session.available)throw Error('recording_not_ready');
    const slices=(await tx.query<{text_content:string}>("SELECT text_content FROM course_session_slices WHERE session_id=$1 AND state='ready'",[id])).rows;
    const transcribeRecording=!slices.some(slice=>classroomTranscriptText(slice.text_content));
    await tx.query(`INSERT INTO course_work_items(workspace_id,learner_id,session_id,kind,item_key,input)
     VALUES($1,$2,$3,'finalize','finalize',$4::jsonb)
     ON CONFLICT(session_id,item_key) DO UPDATE SET input=course_work_items.input||excluded.input,
      state='queued',lease_token=NULL,lease_until=NULL,error=NULL,run_after=now()`,
     [actor.workspaceId,learnerId,id,JSON.stringify({recordingUploadProtocol:6,transcribeRecording})]);
    await tx.query("UPDATE course_sessions SET state='finishing',revision=revision+1,updated_at=now() WHERE id=$1",[id]);
    return (await tx.query<{id:string}>("SELECT id FROM course_note_sections WHERE session_id=$1 AND state='failed' AND note_id IS NULL",[id])).rows.map(section=>section.id);
   });
   for(const sectionId of retrySections)await startSectionNote(runtime,actor,id,sectionId);
   return store.read(learnerId,id);
  },
  async finish(learnerId:string,id:string,input:{manifest:unknown;marks:unknown;cards:unknown;photoVersionIds?:string[]}){
   const record=await store.read(learnerId,id);
   if(record.state==='cancelled')throw Error('not_found');
   if(!Array.isArray(input.marks)||input.marks.length>1000||input.marks.some(m=>!m||!['important','question'].includes(m.type)||typeof m.text!=='string'||m.text.length>2000||!Number.isFinite(m.seconds)||m.seconds<0||m.seconds>14400)||!validNotebookCards(input.cards))throw Error('invalid_request');
   await runtime.withTenant({learnerId,workspaceId:record.workspaceId},async tx=>{
    await requireSiteOrTaskConsent(tx,learnerId,undefined);
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-data:'+learnerId]);
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['recording-budget:'+learnerId]);
    const row=(await tx.query<{final_manifest:unknown}>('SELECT final_manifest FROM classroom_records WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!row)throw Error('not_found');
    const saved=(await tx.query<{sequence:number;sha256:string;size:number}>('SELECT sequence,sha256,size_bytes AS size FROM course_recording_chunks WHERE session_key=$1 AND workspace_id=$2 AND learner_id=$3 ORDER BY sequence',[id,record.workspaceId,learnerId])).rows;
    const manifest=input.manifest;validateRecordingManifest(manifest,saved,true);
    if(row.final_manifest){
     const previous=row.final_manifest as RecordingManifest;
     if(JSON.stringify(previous.segments)!==JSON.stringify(manifest.segments)||previous.durationMs!==manifest.durationMs||previous.chunks.length!==manifest.chunks.length||previous.chunks.some((c,i)=>c.sequence!==manifest.chunks[i].sequence||c.sha256!==manifest.chunks[i].sha256||c.size!==manifest.chunks[i].size))throw Error('idempotency_conflict');
     await queueRecordingUpload(tx,{learnerId,workspaceId:record.workspaceId},id);return;
    }
    const photos=input.photoVersionIds??[];if(!Array.isArray(photos)||photos.length>9||photos.some(p=>!uuid(p)))throw Error('invalid_request');
    if(photos.length&&(await tx.query('SELECT id FROM document_versions WHERE id=ANY($1::uuid[]) AND workspace_id=$2',[photos,record.workspaceId])).rows.length!==new Set(photos).size)throw Error('not_found');
    await tx.query('UPDATE classroom_records SET final_manifest=$2 WHERE id=$1',[id,JSON.stringify(manifest)]);
    await tx.query("UPDATE course_sessions SET state='finishing',duration_ms=$2,marks=$3,revision=revision+1,updated_at=now() WHERE id=$1 AND state IN ('active','partial')",[id,manifest.durationMs,JSON.stringify(input.marks)]);
    await tx.query(`UPDATE classroom_records SET materials=materials || coalesce((SELECT jsonb_agg(jsonb_build_object('workspaceId',$2::text,'documentVersionId',v::text)) FROM unnest($3::uuid[]) v WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(materials) m WHERE m->>'documentVersionId'=v::text)),'[]') WHERE id=$1`,[id,record.workspaceId,photos]);
    await tx.query('UPDATE course_notebooks SET cards=$2,version=version+1,updated_at=now() WHERE id=(SELECT notebook_id FROM course_sessions WHERE id=$1)',[id,JSON.stringify(input.cards)]);
    await queueRecordingUpload(tx,{learnerId,workspaceId:record.workspaceId},id);
   });await queueLiveSummaries(runtime,{learnerId,workspaceId:record.workspaceId},id,true);await queueLiveQuestions(runtime,{learnerId,workspaceId:record.workspaceId},id,true);return store.read(learnerId,id);
  },
 };return store;
}
export const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[47][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
