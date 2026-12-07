import {runMediaProcess} from './media-process';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {normalizedWavDuration} from './audio-wav';

type Input={content:Buffer;scanStatus:string;signal?:AbortSignal};
type Options={ffmpegPath?:string;temporaryRoot?:string;maxDurationMs?:number;timeoutMs?:number};
/** Run only in an isolated worker after a persisted clean scan; never in a Web route.
 * Temporary names are generated internally. No shell, remote input URLs or stderr logging.
 */
export async function normalizeRecording(input:Input,options:Options={}):Promise<{wav:Buffer;durationMs:number}>{
 if(input.scanStatus!=='clean')throw new Error('audio_scan_required');
 input.signal?.throwIfAborted();
 if(!input.content.length||input.content.length>20*1024*1024)throw new Error('audio_size_exceeded');
 const maxDurationMs=options.maxDurationMs??3600000,timeoutMs=options.timeoutMs??60000;
 if(!Number.isSafeInteger(maxDurationMs)||maxDurationMs<1000||maxDurationMs>3600000||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw new Error('audio_config_invalid');
 let durationMs:number|undefined;
 try{durationMs=normalizedWavDuration(input.content,maxDurationMs+1000);}catch{/* Other formats require conversion. */}
 if(durationMs!==undefined){if(durationMs>maxDurationMs)throw Error('audio_duration_exceeded');return {wav:input.content,durationMs};}
 const directory=await mkdtemp(join(options.temporaryRoot??tmpdir(),'sushua-audio-'));
 try{
  const source=join(directory,'source'),target=join(directory,'normalized.wav');
  await writeFile(source,input.content,{mode:0o600});input.signal?.throwIfAborted();
  await convert(options.ffmpegPath??'ffmpeg',[
   '-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',source,'-map','0:a:0','-vn','-dn',
   '-t',String((maxDurationMs+1000)/1000),'-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav',target,
  ],timeoutMs,input.signal);
  input.signal?.throwIfAborted();
  if((await stat(target)).size>120*1024*1024)throw new Error('audio_size_exceeded');
  const wav=await readFile(target);
  let durationMs:number;
  try{durationMs=normalizedWavDuration(wav,maxDurationMs+1000);}catch{throw new Error('audio_conversion_failed');}
  if(durationMs>maxDurationMs)throw new Error('audio_duration_exceeded');
  return {wav,durationMs};
 }finally{await rm(directory,{recursive:true,force:true});}
}
export async function convert(binary:string,args:string[],timeoutMs:number,signal?:AbortSignal):Promise<void>{
 try{await runMediaProcess(binary,args,{timeout:timeoutMs,signal,maxBuffer:10000});}
 catch(error){
  if(signal?.aborted)throw Error('audio_cancelled');
  if((error as {killed?:boolean}).killed)throw Error('audio_conversion_timeout');
  if((error as NodeJS.ErrnoException).code==='ENOENT')throw Error('audio_converter_unavailable');
  throw Error('audio_conversion_failed');
 }
}
