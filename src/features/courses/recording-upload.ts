import {createHash} from 'node:crypto';
import type {TenantTransaction} from '@/db/postgres/runtime';
import type {CourseActor} from './store';
import {validateRecordingManifest,type RecordingManifest,type RecordingPart} from './classroom-model';

/** Freeze the intended inventory at stop; processing uses only a verified prefix. */
export async function queueRecordingUpload(tx:TenantTransaction,actor:CourseActor,id:string){
 const record=(await tx.query<{final_manifest:RecordingManifest|null}>('SELECT final_manifest FROM classroom_records WHERE id=$1 AND learner_id=$2 FOR UPDATE',[id,actor.learnerId])).rows[0];
 if(!record?.final_manifest)return;
 const saved=(await tx.query<RecordingPart>('SELECT sequence,sha256,size_bytes AS size FROM course_recording_chunks WHERE session_key=$1 AND workspace_id=$2 AND learner_id=$3 ORDER BY sequence',[id,actor.workspaceId,actor.learnerId])).rows;
 validateRecordingManifest(record.final_manifest,saved,true);
 const complete=saved.length===record.final_manifest.chunks.length;
 const revision=createHash('sha256').update(JSON.stringify(saved)).digest('hex');
 await tx.query('UPDATE classroom_records SET upload_complete=$2 WHERE id=$1',[id,complete]);
 // A single finalizer consumes confirmed text. Upload revisions only update
 // recording availability and never restart already delivered notes.
 await tx.query(`INSERT INTO course_work_items(workspace_id,learner_id,session_id,kind,item_key,input)
  VALUES($1,$2,$3,'finalize','finalize',$4::jsonb)
  ON CONFLICT(session_id,item_key) DO UPDATE SET input=course_work_items.input||excluded.input`,
 [actor.workspaceId,actor.learnerId,id,JSON.stringify({recordingUploadProtocol:6,uploadRevision:revision})]);
 await tx.query("UPDATE course_sessions SET revision=revision+1,updated_at=now() WHERE id=$1 AND state<>'cancelled'",[id]);
}
