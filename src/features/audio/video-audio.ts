import {currentUsageWork} from '@/features/energy/server';
import {prepareMediaUsage} from '@/features/energy/usage-server';
import {requireEnergyQuantity} from '@/features/energy/server';
import {COURSE_LIMITS} from '../courses/progressive-model';
import {createHash} from 'node:crypto';
import {mkdtemp,open,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {convert} from './normalize-recording';import {normalizedWavDuration} from './audio-wav';
import type {AudioTranscript} from './audio-transcript';
import {
  evaluateSubtitleQuality,
  hasImageSubtitleStream,
  parseSubtitleCues,
  selectTextSubtitleStream,
  type SelectedSubtitle,
  type VideoStream,
} from './subtitle-captions';
import {runMediaProcess as execute} from './media-process';
export type AudioParsePath='subtitle_fast'|'ffmpeg_asr';
export type TranscribeVideoResult={transcript:AudioTranscript;path:AudioParsePath;fallbackReason?:string;normalizedSha256?:string};

/** Worker-only: persisted clean scan, bounded stream, local generated paths, no shell. */
export async function extractVideoAudio(input:{source:AsyncIterable<Uint8Array>;sizeBytes:number;sha256:string;scanStatus:string;signal:AbortSignal},options:{temporaryRoot?:string}={}):Promise<{wav:Buffer;durationMs:number}>{
 const prepared=await prepareVideoSource(input,options);
 try{
  await requireEnergyQuantity(prepared.durationMs);
 if(currentUsageWork())await prepareMediaUsage(currentUsageWork()!,prepared.durationMs);
  return await extractPreparedVideoAudio(prepared,input.signal);
 }finally{await prepared.close();}
}

export function videoAudioFfmpegArgs(source:string,target:string):string[]{
 return ['-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',source,'-map','0:a:0','-vn','-dn','-t',String(COURSE_LIMITS.durationMs/1000+1),'-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav',target];
}

export function videoSubtitleFfmpegArgs(source:string,target:string,streamIndex:number,format:'webvtt'|'srt'):string[]{
 if(!Number.isInteger(streamIndex)||streamIndex<0||streamIndex>4096)throw Error('video_invalid');
 return ['-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',source,'-map',`0:${streamIndex}`,'-an','-vn','-dn','-t',String(COURSE_LIMITS.durationMs/1000+1),'-c:s',format,'-f',format,target];
}

export async function transcribeVideoMedia(input:{
 durationMs:number;
 streams:VideoStream[];
 extractSubtitles:(selected:SelectedSubtitle)=>Promise<{format:'webvtt'|'srt';body:string}>;
 extractAudio:()=>Promise<{wav:Buffer;durationMs:number}>;
 transcribeWav:(wav:Buffer)=>Promise<AudioTranscript>;
}):Promise<TranscribeVideoResult>{
 const selected=selectTextSubtitleStream(input.streams);
 let fallbackReason:string|undefined;
 if(selected){
  try{
   const extracted=await input.extractSubtitles(selected);
   const cues=parseSubtitleCues(extracted.body,extracted.format).map(cue=>({
    ...cue,
    endMs:Math.min(cue.endMs,input.durationMs),
   })).filter(cue=>cue.text&&cue.endMs>cue.startMs);
   const gate=evaluateSubtitleQuality({cues,durationMs:input.durationMs});
   if(gate.accepted){
    return {
     path:'subtitle_fast',
     transcript:{
      provider:'ffmpeg',
      model:selected.codecName,
      requestId:'local',
      durationMs:input.durationMs,
      text:cues.map(cue=>cue.text).join('\n'),
      segments:cues,
     },
    };
   }
   fallbackReason=gate.failures[0];
  }catch{
   fallbackReason='subtitle_extract_failed';
  }
 }else fallbackReason=hasImageSubtitleStream(input.streams)?'image_subtitle':'no_subtitle';
 const audio=await input.extractAudio();
 const transcript=await input.transcribeWav(audio.wav);
 return {path:'ffmpeg_asr',transcript,fallbackReason,normalizedSha256:createHash('sha256').update(audio.wav).digest('hex')};
}

export async function recognizeVideo(input:{
 source:AsyncIterable<Uint8Array>;
 sizeBytes:number;
 sha256:string;
 scanStatus:string;
 signal:AbortSignal;
 transcribeWav:(wav:Buffer,offsetMs?:number)=>Promise<AudioTranscript>;
 onChunk?:(transcript:AudioTranscript,offsetMs:number)=>Promise<void>;
},options:{temporaryRoot?:string}={}):Promise<TranscribeVideoResult&{sourceSha256:string}>{
 const prepared=await prepareVideoSource(input,options);
 try{
  await requireEnergyQuantity(prepared.durationMs);
 if(currentUsageWork()&&!input.onChunk)await prepareMediaUsage(currentUsageWork()!,prepared.durationMs);
  const chunked=async()=>{
   const all:AudioTranscript['segments']=[];const requestIds:string[]=[],recognitions:NonNullable<AudioTranscript['recognitions']>=[];let provider:AudioTranscript['provider']='ffmpeg',model='';
   for(let offset=0;offset<prepared.durationMs;offset+=60000){
    input.signal.throwIfAborted();if(currentUsageWork())await prepareMediaUsage(currentUsageWork()!,Math.min(prepared.durationMs,offset+60000));const target=join(prepared.directory,'slice.wav');const seconds=Math.min(60000,prepared.durationMs-offset)/1000;
    await convert('ffmpeg',['-nostdin','-v','error','-y','-protocol_whitelist','file,pipe','-ss',String(offset/1000),'-i',prepared.sourcePath,'-map','0:a:0','-t',String(seconds),'-vn','-dn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav',target],60000,input.signal);
    const wav=await readFile(target);const durationMs=normalizedWavDuration(wav,61000);let transcript:AudioTranscript;
    try{transcript=await input.transcribeWav(wav,offset);}catch(e){if(!(e instanceof Error)||e.message!=='asr_no_speech')throw e;transcript={provider:'ffmpeg',model:'silent',requestId:'local',durationMs,text:'',segments:[]};}
    await input.onChunk?.(transcript,offset);if(transcript.segments.length){provider=transcript.provider;model=transcript.model;recognitions.push(...(transcript.recognitions??[{provider:transcript.provider,model:transcript.model,requestId:transcript.requestId,startMs:0,endMs:durationMs}]).map(r=>({...r,startMs:r.startMs+offset,endMs:r.endMs+offset})));}requestIds.push(transcript.requestId);all.push(...transcript.segments.map(s=>({...s,startMs:s.startMs+offset,endMs:s.endMs+offset})));
   }
   if(!all.length)throw Error('asr_no_speech');if(recognitions.some(r=>r.provider!==provider||r.model!==model)){provider='mixed';model='multiple';}return {wav:Buffer.alloc(0),durationMs:prepared.durationMs,transcript:{provider,model,requestId:requestIds.join(','),durationMs:prepared.durationMs,text:all.map(s=>s.text).join('\n'),segments:all,recognitions}};
  };
  if(input.onChunk||prepared.durationMs>3600000){
   const selected=selectTextSubtitleStream(prepared.streams);
   if(selected){
    let cues:AudioTranscript['segments']=[];
    try{const extracted=await extractPreparedVideoSubtitles(prepared,selected,input.signal);cues=parseSubtitleCues(extracted.body,extracted.format).map(s=>({...s,endMs:Math.min(s.endMs,prepared.durationMs)})).filter(s=>s.endMs>s.startMs);}catch(e){if(input.signal.aborted)throw e;}
    if(evaluateSubtitleQuality({cues,durationMs:prepared.durationMs}).accepted){
     for(let offset=0;offset<prepared.durationMs;offset+=60000){const segments=cues.filter(s=>s.startMs>=offset&&s.startMs<offset+60000).map(s=>({...s,startMs:s.startMs-offset,endMs:s.endMs-offset}));await input.onChunk?.({provider:'ffmpeg',model:selected.codecName,requestId:'local',durationMs:Math.min(60000,prepared.durationMs-offset),text:segments.map(s=>s.text).join('\n'),segments},offset);}
     return {sourceSha256:input.sha256,path:'subtitle_fast',transcript:{provider:'ffmpeg',model:selected.codecName,requestId:'local',durationMs:prepared.durationMs,text:cues.map(s=>s.text).join('\n'),segments:cues}};
    }
   }
   const result=await chunked();return {sourceSha256:input.sha256,path:'ffmpeg_asr',transcript:result.transcript};
  }
  const routed=await transcribeVideoMedia({
   durationMs:prepared.durationMs,
   streams:prepared.streams,
   extractSubtitles:selected=>extractPreparedVideoSubtitles(prepared,selected,input.signal),
   extractAudio:()=>extractPreparedVideoAudio(prepared,input.signal),
   transcribeWav:input.transcribeWav,
  });
  return {sourceSha256:input.sha256,...routed};
 }finally{await prepared.close();}
}

type PreparedVideo={directory:string;sourcePath:string;durationMs:number;streams:VideoStream[];close:()=>Promise<void>};

async function prepareVideoSource(input:{source:AsyncIterable<Uint8Array>;sizeBytes:number;sha256:string;scanStatus:string;signal:AbortSignal},options:{temporaryRoot?:string}={}):Promise<PreparedVideo>{
 input.signal.throwIfAborted();
 if(input.scanStatus!=='clean')throw Error('audio_scan_required');
 if(!Number.isSafeInteger(input.sizeBytes)||input.sizeBytes<1||input.sizeBytes>512*1024*1024)throw Error('video_size_exceeded');
 const directory=await mkdtemp(join(options.temporaryRoot??tmpdir(),'sushua-video-'));
 const close=()=>rm(directory,{recursive:true,force:true});
 try{
  const sourcePath=join(directory,'source.mp4');const file=await open(sourcePath,'wx',0o600);const hash=createHash('sha256');let size=0;
  try{for await(const chunk of input.source){input.signal.throwIfAborted();size+=chunk.byteLength;if(size>input.sizeBytes)throw Error('video_source_mismatch');hash.update(chunk);await file.writeFile(chunk);}}finally{await file.close();}
  if(size!==input.sizeBytes||hash.digest('hex')!==input.sha256)throw Error('video_source_mismatch');
  let probe:{streams?:Array<{index?:number;codec_type?:string;codec_name?:string;tags?:{language?:string}}>;format?:{duration?:string}};
  try{
   const result=await execute('ffprobe',[
    '-v','error','-protocol_whitelist','file,pipe',
    '-show_entries','stream=index,codec_type,codec_name:stream_tags=language:format=duration',
    '-of','json',sourcePath,
   ],{signal:input.signal,timeout:30000,maxBuffer:100000});
   probe=JSON.parse(result.stdout);
  }catch{input.signal.throwIfAborted();throw Error('video_invalid');}
  const duration=Number(probe.format?.duration);if(!Number.isFinite(duration)||duration<=0)throw Error('video_invalid');if(duration>COURSE_LIMITS.durationMs/1000)throw Error('audio_duration_exceeded');
  const streams=(probe.streams??[]).flatMap((stream):VideoStream[]=>{
   if(!Number.isInteger(stream.index)||(stream.index??-1)<0)return [];
   return [{index:stream.index!,codec_type:stream.codec_type,codec_name:stream.codec_name,tags:stream.tags}];
  });
  return {directory,sourcePath,durationMs:Math.round(duration*1000),streams,close};
 }catch(error){
  await close();
  throw error;
 }
}

async function extractPreparedVideoAudio(prepared:PreparedVideo,signal:AbortSignal):Promise<{wav:Buffer;durationMs:number}>{
 signal.throwIfAborted();
 if(!prepared.streams.some(stream=>stream.codec_type==='audio'))throw Error('video_no_audio');
 const target=join(prepared.directory,'normalized.wav');
 await convert('ffmpeg',videoAudioFfmpegArgs(prepared.sourcePath,target),120000,signal);
 const wav=await readFile(target);const durationMs=normalizedWavDuration(wav,3601000);if(durationMs>3600000)throw Error('audio_duration_exceeded');
 return {wav,durationMs};
}

async function extractPreparedVideoSubtitles(prepared:PreparedVideo,selected:SelectedSubtitle,signal:AbortSignal):Promise<{format:'webvtt'|'srt';body:string}>{
 signal.throwIfAborted();
 for(const format of ['webvtt','srt'] as const){
  const target=join(prepared.directory,`captions.${format==='webvtt'?'vtt':'srt'}`);
  try{
   await convert('ffmpeg',videoSubtitleFfmpegArgs(prepared.sourcePath,target,selected.index,format),30000,signal);
   const body=await readFile(target,'utf8');
   if(body.length>4*1024*1024)throw Error('subtitle_extract_failed');
   return {format,body};
  }catch(error){
   if(signal.aborted)throw error;
   if(format==='srt')throw error instanceof Error&&error.message==='audio_cancelled'?error:Error('subtitle_extract_failed');
  }
 }
 throw Error('subtitle_extract_failed');
}
