import {getCourseMediaFile,putCourseMediaFile} from './media-storage';
import {audioApiKey} from '@/features/audio/mimo-audio';
import {mkdtemp,readFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {extract,fetchPublicSource,downloadPublicMedia} from './link-source';import {offsetSegments,parseVideoSubtitles,validateSegments,type TimedSegment} from './link-contract';import {transcribeMediaWav} from '@/features/audio/media-transcription';import {readAiControl} from '@/features/ai/ai-control';
import {normalizedWavDuration} from '@/features/audio/audio-wav';
import {runMediaProcess as exec} from '../audio/media-process';
import {mediaSourceCache} from './media-source-cache';
type EpisodePorts={extract:typeof extract;fetchPublicSource:typeof fetchPublicSource;getCourseMediaFile:typeof getCourseMediaFile;putCourseMediaFile:typeof putCourseMediaFile;downloadPublicMedia:typeof downloadPublicMedia;transcribeMediaWav:typeof transcribeMediaWav;audioApiKey:typeof audioApiKey;control:()=>unknown;cache:Pick<typeof mediaSourceCache,'use'>};
const episodePorts:EpisodePorts={extract,fetchPublicSource,getCourseMediaFile,putCourseMediaFile,downloadPublicMedia,transcribeMediaWav,audioApiKey,control:()=>readAiControl('document.parse',128,180000),cache:mediaSourceCache};
type EpisodeAudio={url:string;backup_urls?:string[]};
/** Retry only public source transport failures, never ASR or storage writes. */
export async function downloadEpisodeAudio(audio:EpisodeAudio,path:string,signal:AbortSignal,download=downloadPublicMedia){
 const bounded=AbortSignal.any([signal,AbortSignal.timeout(180000)]);
 const urls=[...new Set([audio.url,...(audio.backup_urls??[])])].slice(0,3);
 for(let i=0;i<urls.length;i++){
  bounded.throwIfAborted();await rm(path,{force:true});
  try{await download(urls[i],path,bounded);return;}catch(error){
   bounded.throwIfAborted();
   const code=(error as NodeJS.ErrnoException).code??'',message=error instanceof Error?error.message:'';
   if(i===urls.length-1||!(['CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EAI_AGAIN','ENOTFOUND'].includes(code)||['source_unavailable','source_response_timeout'].includes(message)))throw error;
  }
 }
}
export function* episodeAudioWindows(durationSeconds:number){
 if(!Number.isFinite(durationSeconds)||durationSeconds<=0||durationSeconds>86400)throw Error('video_duration_exceeded');
 const durationMs=Math.round(durationSeconds*1000);if(durationMs<1)throw Error('video_duration_exceeded');
 for(let startMs=0;startMs<durationMs;startMs+=60000){const endMs=Math.min(durationMs,startMs+60000);yield {startMs,endMs,durationMs:endMs-startMs};}
}
function episodeWindowSamples(windowMs:number){if(!Number.isFinite(windowMs)||windowMs<=0||windowMs>60000)throw Error('invalid_episode_window');const samples=Math.floor(windowMs*16);if(samples<1)throw Error('invalid_episode_window');return samples;}
/** Native windows have explicit timeline boundaries; ordinary uploads retain every sample. */
export function boundEpisodeWavWindow(wav:Buffer,windowMs:number){
 const maximumBytes=episodeWindowSamples(windowMs)*2;normalizedWavDuration(wav);
 for(let offset=12;offset+8<=wav.length;){const size=wav.readUInt32LE(offset+4),start=offset+8;
  if(wav.toString('ascii',offset,offset+4)==='data'){
   if(size<=maximumBytes)return wav;
   const result=Buffer.concat([wav.subarray(0,start),wav.subarray(start,start+maximumBytes),wav.subarray(start+size)]);
   result.writeUInt32LE(maximumBytes,offset+4);result.writeUInt32LE(result.length-8,4);return result;
  }offset=start+size+size%2;
 }throw Error('asr_wav_invalid');
}
export async function readEpisodeTranscript(url:string,chunks:Record<string,TimedSegment[]>,save:(chunks:Record<string,TimedSegment[]>,stage:string)=>Promise<void>,signal:AbortSignal,options:{cache?:{read:(key:string)=>Promise<string>;write:(key:string,value:string)=>Promise<void>};beforeChunk?:(endMs:number)=>Promise<void>;onMetadata?:(metadata:Record<string,unknown>)=>Promise<void>;onText?:(text:string,startMs:number,durationMs:number)=>Promise<void>;onChunk?:(segments:TimedSegment[],offsetMs:number,durationMs:number)=>Promise<void>;oneWindow?:boolean;mediaKey?:string}={},ports:EpisodePorts=episodePorts){
 const {extract,fetchPublicSource,getCourseMediaFile,putCourseMediaFile,downloadPublicMedia,transcribeMediaWav,audioApiKey}=ports;
 let metadata:Record<string,unknown>|undefined;
 if(!Object.keys(chunks).length){await save(chunks,'subtitles');metadata=await extract('video',url,signal);}
 if(metadata?.context&&typeof metadata.context==='object')await options.onMetadata?.(metadata.context as Record<string,unknown>);
 const sub=metadata?.subtitle as {url:string;ext:string}|undefined;
 if(sub){let segments:TimedSegment[]|undefined;try{segments=parseVideoSubtitles((await fetchPublicSource(sub.url,5000000,signal)).bytes.toString('utf8'),sub.ext);}catch(error){if(signal.aborted)throw error;/* unavailable subtitles can use the public audio instead */}if(segments?.length){const duration=segments.at(-1)!.endMs;for(let start=0;start<duration;start+=60000)await options.onChunk?.(segments.filter(s=>s.startMs>=start&&s.startMs<start+60000),start,Math.min(60000,duration-start));return segments;}}
 await save(chunks,'transcribing');
 const dir=await mkdtemp(join(tmpdir(),'sushua-course-'));
 try{
  const load=async(path:string)=>{let cached=false;if(options.mediaKey){try{await getCourseMediaFile(options.mediaKey,path,signal);cached=true;}catch(error){signal.throwIfAborted();if((error as {$metadata?:{httpStatusCode?:number}}).$metadata?.httpStatusCode!==404)throw error;}}if(!cached){metadata??=await extract('video',url,signal);const audio=metadata.audio as EpisodeAudio|undefined;if(!audio?.url)throw Error('video_no_accessible_audio');await downloadEpisodeAudio(audio,path,signal,downloadPublicMedia);if(options.mediaKey)await putCourseMediaFile(options.mediaKey,path,'audio/mp4');}};
  const process=async(path:string)=>{
  const probe=await exec('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',path],{signal,timeout:30000,maxBuffer:10000});const duration=Number(probe.stdout.trim());if(!Number.isFinite(duration)||duration<=0||duration>86400)throw Error('video_duration_exceeded');
  const segments:TimedSegment[]=[];
  const durationMs=Math.round(duration*1000);
  for(const window of episodeAudioWindows(duration)){signal.throwIfAborted();const start=window.startMs/1000,key=String(start);
   if(!Object.hasOwn(chunks,key)){
    await options.beforeChunk?.(window.endMs);await save(chunks,'transcribing');ports.control();
    const windowMs=window.durationMs,output=join(dir,'segment.wav');await exec('ffmpeg',['-nostdin','-v','error','-y','-protocol_whitelist','file,pipe','-ss',String(start),'-i',path,'-t','60','-vn','-ac','1','-ar','16000','-af',`aresample=16000,atrim=end_sample=${episodeWindowSamples(windowMs)}`,'-c:a','pcm_s16le',output],{signal,timeout:60000,maxBuffer:10000});
    const decoded=await readFile(output);if(decoded.length>20000000)throw Error('source_size_exceeded');const wav=boundEpisodeWavWindow(decoded,windowMs);
    try{const recognized=await transcribeMediaWav({wav,apiKey:audioApiKey(),aiConsent:true,signal,onText:options.onText?(text,offset,duration)=>options.onText!(text,window.startMs+offset,duration):undefined},options.cache);chunks[key]=offsetSegments(recognized.segments,window.startMs);}catch(error){if(error instanceof Error&&error.message==='asr_no_speech')chunks[key]=[];else throw error;}
    await save(chunks,'transcribing');
    await options.onChunk?.(chunks[key],window.startMs,window.durationMs);
    if(options.oneWindow&&window.endMs<durationMs)throw Error('course_work_pending');
   }else await options.onChunk?.(chunks[key],window.startMs,window.durationMs);
   segments.push(...chunks[key]);
  }
  return validateSegments(segments);
  };
  if(options.mediaKey)return await ports.cache.use(options.mediaKey,load,process);
  const path=join(dir,'source.m4a');await load(path);return await process(path);
 }finally{await rm(dir,{recursive:true,force:true});}
}
