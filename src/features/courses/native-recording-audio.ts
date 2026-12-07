import {runMediaProcess} from '../audio/media-process';

type Runner=typeof runMediaProcess;

export function nativeRecordingDurationMatches(actual:number,expected:number){
 if(!Number.isInteger(actual)||actual<=0||!Number.isInteger(expected)||expected<=0)return false;
 const tolerance=Math.min(1000,Math.max(1,Math.floor(expected/10)),Math.max(25,Math.ceil(expected/10000)));
 return Math.abs(actual-expected)<=tolerance;
}

/** Preserve the original; create an indexed AAC copy on the shared media worker. */
export async function convertNativeRecording(input:string,output:string,expectedDurationMs:number,signal:AbortSignal,run:Runner=runMediaProcess){
 signal.throwIfAborted();
 await run('ffmpeg',['-nostdin','-v','error','-y','-protocol_whitelist','file,pipe','-i',input,'-map','0:a:0','-vn','-c:a','aac','-b:a','64k','-movflags','+faststart',output],{signal,timeout:300000,maxBuffer:10000});
 const probe=await run('ffprobe',['-v','error','-show_entries','format=duration','-of','default=nw=1:nk=1',output],{signal,timeout:30000,maxBuffer:1000});
 const durationMs=Math.round(Number(probe.stdout.trim())*1000);
 if(!nativeRecordingDurationMatches(durationMs,expectedDurationMs))throw Error('recording_duration_mismatch');
 return durationMs;
}
