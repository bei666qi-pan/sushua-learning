import type {PostgresRuntime} from '@/db/postgres/runtime';
import {transcriptCorrectionEnabled,transcriptCorrectionService} from '../audio/transcript-correction-server';
import {correctionFingerprint,type TranscriptEvidence,type TranscriptSegment} from '../audio/transcript-correction';
import type {CourseActor} from './store';
import {createCourseStore} from './store';
import {classroomTranscriptText} from '@/features/audio/asr-text';
import type {CorrectionInput} from '../audio/transcript-correction-run';

type SessionCorrectionInput=CorrectionInput&{sourceFingerprint?:string};

export async function correctedSessionSource(runtime:PostgresRuntime,actor:CourseActor,sessionId:string,sectionId:string,segments:TranscriptSegment[],signal:AbortSignal,classroom=false){
 const service=transcriptCorrectionService(runtime,actor,{kind:'session',id:sessionId});
 const key='terms-v1:context:'+sectionId;
 const prior=await service.journal.read(key);
 const sourceFingerprint=correctionFingerprint(segments,[]);
 if(prior){
  const frozen:SessionCorrectionInput=prior.response?JSON.parse(prior.response.reply):prior.input as SessionCorrectionInput;
  if((frozen.sourceFingerprint??correctionFingerprint(frozen.segments,[]))!==sourceFingerprint)throw Error('sources_not_ready');
  const result=await service.correct(frozen,signal);
  return {...result,bindDocument:(id:string)=>service.journal.bindDocument(result.fingerprint,id)};
 }
 if(classroom)segments=segments.map(segment=>({...segment,text:classroomTranscriptText(segment.text)})).filter(segment=>segment.text);
 if(!segments.length||!transcriptCorrectionEnabled(actor.learnerId))return {segments,bindDocument:async()=>{}};
 const data=await runtime.withTenant(actor,async tx=>{
  const session=(await tx.query<{title:string;source_url:string|null;transcription_context:Record<string,unknown>;material_version_ids:string[]}>(
   'SELECT title,source_url,transcription_context,material_version_ids FROM course_sessions WHERE id=$1 AND workspace_id=$2 AND learner_id=$3',[sessionId,actor.workspaceId,actor.learnerId])).rows[0];if(!session)throw Error('not_found');
  const adjacent=(await tx.query<{text_content:string}>(`SELECT text_content FROM course_session_slices WHERE session_id=$1 AND state='ready' AND (end_ms<=$2 OR start_ms>=$3)
   ORDER BY least(abs(end_ms-$2),abs(start_ms-$3)) LIMIT 2`,[sessionId,segments[0]?.startMs??0,segments.at(-1)?.endMs??0])).rows;
  const references=(await tx.query<{materials:Array<{workspaceId:string;documentVersionId:string}>}>('SELECT materials FROM classroom_records WHERE id=$1',[sessionId])).rows[0]?.materials??[];
  return {session,adjacent,references};
 });
 const evidence:TranscriptEvidence[]=[{id:'title',text:data.session.title},{id:'metadata',text:JSON.stringify(data.session.transcription_context).slice(0,3000)}];
 const store=createCourseStore(runtime);
 const refs=[...data.session.material_version_ids.map(documentVersionId=>({...actor,documentVersionId})),...data.references.map(r=>({...actor,...r}))];
 let remaining=6000;
 for(const ref of refs){
  if(remaining<=0)break;
  try{for(const s of await store.sources(ref,ref.documentVersionId)){if(remaining<=0)break;const text=s.text.slice(0,Math.min(remaining,2000));remaining-=text.length;evidence.push({id:'material:'+s.id,text});}}
  catch(error){if(!(error instanceof Error)||error.message!=='not_found')throw error;}
 }
 const input:SessionCorrectionInput={title:data.session.title,segments,evidence,context:data.adjacent.map(s=>classroom?classroomTranscriptText(s.text_content):s.text_content).filter(Boolean).map(text=>text.slice(0,2000)),allowWeb:true,...(classroom?{sourceFingerprint}:{})};
 if(!await service.journal.claim(key,input))throw Error('transcript_checkpoint_conflict');
 await service.journal.save(key,{state:'received',input:null,response:{provider:'local',model:'terms-v1',reply:JSON.stringify(input)}});
 const result=await service.correct(input,signal);
 return {...result,bindDocument:(id:string)=>service.journal.bindDocument(result.fingerprint,id)};
}
