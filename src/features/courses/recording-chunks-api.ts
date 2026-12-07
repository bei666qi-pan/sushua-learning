import {queueRecordingUpload} from './recording-upload';
import type {RecordingManifest} from './classroom-model';
import {isEnergyUnlimited} from '@/features/energy/server';
import {COURSE_LIMITS} from './progressive-model';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {readCourseBody} from './request-body';
import {createHash} from 'node:crypto';import {getPostgresServerRuntime} from '@/db/postgres/server';import {requireSiteOrTaskConsent} from '@/features/ai/site-consent';import {putCourseMedia,courseMediaStream} from './media-storage';import type {CourseActor} from './store';
export async function recordingChunks(request:Request,actor:CourseActor){
 const session=new URL(request.url).searchParams.get('session');if(!session||!/^([a-f\d]{8}-[a-f\d]{4}-[47][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12})$/i.test(session))throw Error('invalid_request');
 const runtime=getPostgresServerRuntime();
 if(request.method==='GET'){
  const value=new URL(request.url).searchParams.get('sequence');
  if(value!==null){const requested=Number(value);if(!value.trim()||!Number.isInteger(requested)||requested<0)throw Error('invalid_request');
   const chunk=await runtime.withTenant(actor,async tx=>(await tx.query<{object_key:string;mime_type:string}>('SELECT object_key,mime_type FROM course_recording_chunks WHERE workspace_id=$1 AND learner_id=$2 AND session_key=$3 AND sequence=$4',[actor.workspaceId,actor.learnerId,session,requested])).rows[0]);if(!chunk)throw Error('not_found');
   const media=await courseMediaStream(chunk.object_key);return new Response(media.Body!.transformToWebStream(),{headers:{'content-type':chunk.mime_type,'cache-control':'private, no-store',vary:'Cookie'}});
  }
  return runtime.withTenant(actor,async tx=>{const rows=(await tx.query<{sequence:number;mime_type:string}>('SELECT sequence,mime_type FROM course_recording_chunks WHERE workspace_id=$1 AND learner_id=$2 AND session_key=$3 ORDER BY sequence',[actor.workspaceId,actor.learnerId,session])).rows;return {chunks:rows.map(row=>({sequence:row.sequence,mime:row.mime_type,url:`/api/v1/workspaces/${actor.workspaceId}/course/recording-chunks?session=${session}&sequence=${row.sequence}`}))};});
 }
 const sequenceHeader=request.headers.get('x-recording-sequence'),sequence=Number(sequenceHeader),mime=request.headers.get('content-type')?.split(';')[0];if(sequenceHeader===null||!sequenceHeader.trim()||!Number.isInteger(sequence)||sequence<0||sequence>(isFeatureEnabled('course_progressive_learning')?COURSE_LIMITS.maxSequence:1500)||!mime||!['audio/webm','audio/mp4'].includes(mime))throw Error('invalid_request');
  const bytes=await readCourseBody(request,6000000);const size=bytes.length;if(!size)throw Error('invalid_request');const hash=createHash('sha256').update(bytes).digest('hex');
 return runtime.withTenant(actor,async tx=>{await requireSiteOrTaskConsent(tx,actor.learnerId,undefined);await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-data:'+actor.learnerId]);await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['recording-budget:'+actor.learnerId]);const existing=(await tx.query<{sha256:string}>('SELECT sha256 FROM course_recording_chunks WHERE workspace_id=$1 AND learner_id=$2 AND session_key=$3 AND sequence=$4',[actor.workspaceId,actor.learnerId,session,sequence])).rows[0];if(existing){if(existing.sha256!==hash)throw Error('idempotency_conflict');return {saved:true,replayed:true};}
 const record=(await tx.query<{final_manifest:RecordingManifest|null}>('SELECT final_manifest FROM classroom_records WHERE id=$1 AND workspace_id=$2 AND learner_id=$3 FOR UPDATE',[session,actor.workspaceId,actor.learnerId])).rows[0];
 if(record?.final_manifest){const expected=record.final_manifest.chunks[sequence];if(!expected||expected.sha256!==hash||expected.size!==size)throw Error('idempotency_conflict');}
 const current=(await tx.query<{total:string}>('SELECT coalesce(sum(size_bytes),0)::text AS total FROM course_recording_chunks WHERE workspace_id=$1 AND learner_id=$2 AND session_key=$3',[actor.workspaceId,actor.learnerId,session])).rows[0];if(Number(current.total)+size>(isFeatureEnabled('course_progressive_learning')?COURSE_LIMITS.recordingBytes:20*1024*1024))throw Error('recording_size_exceeded');
 const daily=(await tx.query<{total:string}>("SELECT coalesce(sum(size_bytes),0)::text AS total FROM course_recording_chunks WHERE learner_id=$1 AND created_at>=date_trunc('day',now())",[actor.learnerId])).rows[0];if(!await isEnergyUnlimited(tx)&&Number(daily.total)+size>100*1024*1024)throw Error('recording_quota_exceeded');
 const key=`course-recordings/${actor.workspaceId}/${actor.learnerId}/${session}/${sequence}-${hash}`;await putCourseMedia(key,bytes,mime,tx);await tx.query('INSERT INTO course_recording_chunks(workspace_id,learner_id,session_key,sequence,mime_type,sha256,object_key,size_bytes) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[actor.workspaceId,actor.learnerId,session,sequence,mime,hash,key,size]);await queueRecordingUpload(tx,actor,session);return {saved:true,replayed:false};});
}
