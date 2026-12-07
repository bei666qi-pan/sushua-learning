import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {v7 as uuidv7} from 'uuid';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {transcribeAudio} from '@/features/audio/asr-router';
import {audioApiKey,audioModelEnvironment} from '@/features/audio/mimo-audio';
import {runMediaProcess} from '@/features/audio/media-process';
import {currentUsageWork,requireEnergyQuantity} from '@/features/energy/server';
import {billUsageEvents,prepareMediaUsage,usagePublication} from '@/features/energy/usage-server';
import {visibleCharacters} from '@/features/energy/usage-v2';
import {getCourseMediaFile} from './media-storage';
import {prepareRecordingPlayback} from './recording-playback';
import {ownProgressiveCourse} from './progressive-store';
import type {CourseActor} from './store';

type Recognition=Record<string,unknown>;
export type RecordingCheckpoint={
 audioDurationMs?:number;
 recordingSource?:{durationMs:number;sourceKey?:string;partial?:boolean};
 recordingTranscriptThroughMs?:number;
 recognitions?:Recognition[];
};

/** Explicit first transcription, in minute windows with durable paid receipts. */
export async function transcribeRecordingWindow(
 runtime:PostgresRuntime,
 actor:CourseActor,
 sessionId:string,
 checkpoint:RecordingCheckpoint,
 live:()=>Promise<void>,
 save:(checkpoint:RecordingCheckpoint)=>Promise<void>,
 signal:AbortSignal,
){
 if(!checkpoint.recordingSource?.sourceKey||checkpoint.recordingSource.partial){
  const playback=await prepareRecordingPlayback(runtime,actor.learnerId,sessionId,signal);
  if(playback.partial)throw Error('recording_incomplete');
  await requireEnergyQuantity(playback.durationMs);
  checkpoint={...checkpoint,audioDurationMs:playback.durationMs,recordingSource:playback};
  await save(checkpoint);
 }
 const startMs=checkpoint.recordingTranscriptThroughMs??0;
 const recordingSource=checkpoint.recordingSource!;
 const durationMs=recordingSource.durationMs;
 if(startMs>=durationMs)return false;
 const endMs=Math.min(durationMs,startMs+60000);
 const directory=await mkdtemp(join(tmpdir(),'sushua-recording-transcription-'));
 try{
  const source=join(directory,'source'),output=join(directory,'window.wav');
  await getCourseMediaFile(recordingSource.sourceKey!,source,signal);
  await runMediaProcess('ffmpeg',[
   '-nostdin','-v','error','-y','-protocol_whitelist','file,pipe',
   '-ss',String(startMs/1000),'-i',source,'-t',String((endMs-startMs)/1000),
   '-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',output,
  ],{signal,timeout:60000,maxBuffer:10000});
  const wav=await readFile(output),fingerprint=createHash('sha256').update(wav).digest('hex');
  const receipts=checkpoint.recognitions??[];
  let receipt=receipts.find(item=>item.purpose==='initial_transcription'&&item.startMs===startMs&&item.endMs===endMs&&item.fingerprint===fingerprint);
  if(receipt&&['sent','unknown'].includes(String(receipt.status)))throw Error('asr_outcome_unknown');
  const update=async(patch:Recognition)=>{
   receipt={...receipt,...patch};
   checkpoint={...checkpoint,recognitions:[...receipts.filter(item=>item.id!==receipt!.id),receipt]};
   await save(checkpoint);
  };
  let text=typeof receipt?.text==='string'?receipt.text:'';
  if(!receipt){
   if(currentUsageWork())await prepareMediaUsage(currentUsageWork()!,endMs);
   await update({id:uuidv7(),purpose:'initial_transcription',fingerprint,startMs,endMs,status:'sent'});
  }
  if(!['succeeded','no_speech'].includes(String(receipt?.status))){
   try{
    const result=await transcribeAudio({wav,apiKey:audioApiKey(),aiConsent:true,signal},{
     env:audioModelEnvironment().env,timed:false,onAttempt:attempt=>update({attempt}),
    });
    text=result.text;
    await update({status:text.trim()?'succeeded':'no_speech',text,provider:result.provider,model:result.model,requestId:result.requestId,attempts:result.attempts});
   }catch(error){
    if(error instanceof Error&&error.message==='asr_no_speech')await update({status:'no_speech',text:''});
    else{await update({status:'unknown'});throw error;}
   }
  }
  await live();
  await usagePublication(currentUsageWork(),()=>runtime.withTenant(actor,async tx=>{
   const usage=currentUsageWork();
   if(usage)await tx.query('SELECT energy_usage_balance_v2($1)',[usage.requestId]);
   await ownProgressiveCourse(tx,actor);
   await tx.query('SELECT id FROM course_sessions WHERE id=$1 FOR UPDATE',[sessionId]);
   if((await tx.query('SELECT sequence FROM course_session_slices WHERE session_id=$1 AND sha256=$2 AND start_ms=$3 AND end_ms=$4',[sessionId,fingerprint,startMs,endMs])).rows.length)return;
   if(usage&&text.trim()){
    await tx.query('SELECT energy_usage_audio_v2($1,$2,$3,$4)',[usage.requestId,sessionId,startMs,endMs]);
    await billUsageEvents(usage,tx,[{id:'recording-transcript:'+sessionId+':'+fingerprint,dimension:'outputChars',quantity:visibleCharacters(text)}]);
   }
   const sequence=Number((await tx.query<{sequence:number}>('SELECT coalesce(max(sequence),-1)+1 AS sequence FROM course_session_slices WHERE session_id=$1',[sessionId])).rows[0].sequence);
   await tx.query(`INSERT INTO course_session_slices(workspace_id,learner_id,session_id,sequence,start_ms,end_ms,sha256,text_content,state)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'ready')`,[actor.workspaceId,actor.learnerId,sessionId,sequence,startMs,endMs,fingerprint,text]);
  }));
  await save({...checkpoint,recordingTranscriptThroughMs:endMs});
  return true;
 }finally{await rm(directory,{recursive:true,force:true});}
}
