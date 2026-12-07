import {open,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {recordingSegments,type RecordingSegment} from './classroom-model';
import {runMediaProcess} from '../audio/media-process';

/** Decode each independent container before joining; a new recorder resets timestamps. */
export async function assembleRecordingSegments<T extends {sequence:number}>(options:{
 parts:T[];segments:RecordingSegment[];directory:string;output:string;signal:AbortSignal;
 read:(part:T)=>Promise<Uint8Array>;allowIncompleteTail?:boolean;
}){
 const segments=recordingSegments(options.parts,options.segments),files:string[]=[];
 for(const [index,segment] of segments.entries()){
  options.signal.throwIfAborted();
  const source=join(options.directory,`segment-${index}.source`),file=await open(source,'w',0o600);
  try{for(const part of segment.parts){options.signal.throwIfAborted();await file.writeFile(await options.read(part));}}finally{await file.close();}
  const name=`segment-${index}.wav`;
  try{await runMediaProcess('ffmpeg',['-nostdin','-v','error','-y','-protocol_whitelist','file,pipe','-i',source,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',join(options.directory,name)],{signal:options.signal,timeout:120000,maxBuffer:10000});}
  catch(error){if(!options.signal.aborted&&options.allowIncompleteTail&&index===segments.length-1&&files.length)break;throw error;}
  files.push(name);
 }
 if(!files.length)throw Error('recording_incomplete');
 const list=join(options.directory,'segments.txt');await writeFile(list,files.map(name=>`file '${name}'`).join('\n'));
 await runMediaProcess('ffmpeg',['-nostdin','-v','error','-y','-f','concat','-safe','1','-i',list,'-vn','-c:a','libopus','-b:a','32k',options.output],{signal:options.signal,timeout:120000,maxBuffer:10000});
}
