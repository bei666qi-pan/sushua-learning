import {assembleRecordingSegments} from './recording-segments';
import type {RecordingManifest} from './classroom-model';
import {createHash} from 'node:crypto';
import {mkdtemp,open,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PostgresRuntime} from '@/db/postgres/runtime';
import {courseMediaExists,courseMediaInfo,courseMediaUrl,getCourseMediaFile,getCourseMedia,putCourseMediaFile} from './media-storage';
import {createClassroomStore} from './classroom-store';
import {runMediaProcess as exec} from '../audio/media-process';
import {convertNativeRecording,nativeRecordingDurationMatches} from './native-recording-audio';
const pending=new Map<string,Promise<{key:string;durationMs:number}>>();

/** Remux compressed bytes once to add duration/seek indexes; never re-recognize audio. */
export async function prepareRecordingPlayback(runtime:PostgresRuntime,learnerId:string,id:string,signal:AbortSignal):Promise<{key:string;durationMs:number;sourceKey?:string;partial?:boolean}>{
 const record=await createClassroomStore(runtime).read(learnerId,id);
 const snapshot=await runtime.withTenant({learnerId,workspaceId:record.workspaceId},async tx=>{
  const status=(await tx.query<{final_manifest:RecordingManifest|null;upload_complete:boolean}>('SELECT final_manifest,upload_complete FROM classroom_records WHERE id=$1',[id])).rows[0];
  if(!status||!status.final_manifest&&record.state==='active')throw Error('recording_incomplete');
  const saved=(await tx.query<{sequence:number;object_key:string;mime_type:string}>('SELECT sequence,object_key,mime_type FROM course_recording_chunks WHERE workspace_id=$1 AND learner_id=$2 AND session_key=$3 ORDER BY sequence',[record.workspaceId,learnerId,id])).rows;
  const prefix:typeof saved=[];for(const chunk of saved){if(chunk.sequence!==prefix.length)break;prefix.push(chunk);}
  return {partial:!status.upload_complete||!status.final_manifest,data:prefix,segments:status.final_manifest?.segments};
 });
 const {data,partial,segments}=snapshot;
 if(!data.length)throw Error(partial?'recording_prefix_pending':'recording_incomplete');
 const segmented=!!segments&&segments.length>1;
 const ext=!segmented&&data[0].mime_type.includes('mp4')?'m4a':'webm',mime=ext==='m4a'?'audio/mp4':'audio/webm';
 const version=partial||segmented?(partial?'-prefix-':'-segments-')+createHash('sha256').update(JSON.stringify({chunks:data.map(c=>c.object_key),segments})).digest('hex'):'';
 const key=`course-media/${record.workspaceId}/${id}/playback${version}.${ext}`;
 const sourceKey=`course-media/${record.workspaceId}/${id}/recording-source${version}`;
 const info=await courseMediaInfo(key);let durationMs=Number(info?.Metadata?.['duration-ms']??info?.Metadata?.duration_ms);
 if(!Number.isInteger(durationMs)||durationMs<=0){
  const directory=await mkdtemp(join(tmpdir(),'sushua-playback-'));
  try{
   const source=join(directory,'source'),cached=sourceKey;
   if(await courseMediaExists(cached))await getCourseMediaFile(cached,source);
   else if(segmented){await assembleRecordingSegments({parts:data,segments,directory,output:join(directory,'assembled.webm'),signal,read:c=>getCourseMedia(c.object_key),allowIncompleteTail:partial});await rename(join(directory,'assembled.webm'),source);await putCourseMediaFile(sourceKey,source,mime);}
   else{const file=await open(source,'w',0o600);try{for(const c of data){signal.throwIfAborted();await file.writeFile(await getCourseMedia(c.object_key));}}finally{await file.close();}await putCourseMediaFile(sourceKey,source,mime);}
   const output=join(directory,'playback.'+ext);
   try{await exec('ffmpeg',['-nostdin','-v','error','-y','-protocol_whitelist','file,pipe','-i',source,'-vn','-c:a','copy',...(ext==='m4a'?['-movflags','+faststart']:[]),output],{signal,timeout:120000,maxBuffer:10000});}catch(error){if(partial&&!signal.aborted)throw Error('recording_prefix_pending');throw error;}
   const measured=await exec('ffprobe',['-v','error','-show_entries','format=duration','-of','default=nw=1:nk=1',output],{signal,timeout:30000,maxBuffer:1000});durationMs=Math.round(Number(measured.stdout.trim())*1000);
   if(!Number.isInteger(durationMs)||durationMs<=0||durationMs>14401000)throw Error('invalid_recording_duration');
   await putCourseMediaFile(key,output,mime,{'duration-ms':String(durationMs)});
  }finally{await rm(directory,{recursive:true,force:true});}
 }
 await runtime.withTenant({learnerId,workspaceId:record.workspaceId},tx=>tx.query('UPDATE classroom_records SET audio_duration_ms=$2 WHERE id=$1 AND audio_duration_ms IS DISTINCT FROM $2',[id,durationMs]));
 return {key,durationMs,sourceKey,partial};
}
export async function prepareNativeRecordingPlayback(runtime:PostgresRuntime,learnerId:string,id:string,base:{key:string;durationMs:number},signal:AbortSignal){
 const record=await createClassroomStore(runtime).read(learnerId,id),prefix=`course-media/${record.workspaceId}/${id}/`;
 if(!base.key.startsWith(prefix)||!/^playback(?:-(?:prefix|segments)-[a-f0-9]{64})?\.webm$/.test(base.key.slice(prefix.length)))throw Error('invalid_recording_source');
 const key=base.key.slice(0,-5)+'-ios-aac-v1.m4a',info=await courseMediaInfo(key);
 const existing=Number(info?.Metadata?.['duration-ms']??info?.Metadata?.duration_ms);
 if(nativeRecordingDurationMatches(existing,base.durationMs))return {key,durationMs:existing};
 const directory=await mkdtemp(join(tmpdir(),'sushua-native-playback-'));
 try{
  const input=join(directory,'source.webm'),output=join(directory,'playback.m4a');
  await getCourseMediaFile(base.key,input,signal);
  const durationMs=await convertNativeRecording(input,output,base.durationMs,signal);
  await createClassroomStore(runtime).read(learnerId,id);signal.throwIfAborted();
  await putCourseMediaFile(key,output,'audio/mp4',{'duration-ms':String(durationMs)});
  return {key,durationMs};
 }finally{await rm(directory,{recursive:true,force:true});}
}
type RecordingCitation={hash:string;startMs:number;endMs:number};
function parseRecordingCitation(url:URL,native:boolean):RecordingCitation|undefined{
 if(!native)return undefined;
 const names=['source_hash','start_ms','end_ms'],present=names.some(name=>url.searchParams.has(name));
 if(!present)return undefined;
 if(names.some(name=>url.searchParams.getAll(name).length!==1))throw Error('invalid_request');
 const hash=url.searchParams.get('source_hash')!,start=url.searchParams.get('start_ms')!,end=url.searchParams.get('end_ms')!;
 if(!/^[a-f0-9]{64}$/.test(hash)||!/^(?:0|[1-9]\d*)$/.test(start)||!/^(?:0|[1-9]\d*)$/.test(end))throw Error('invalid_request');
 const startMs=Number(start),endMs=Number(end);
 if(!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||startMs<0||endMs<=startMs||endMs>14400000)throw Error('invalid_request');
 return {hash,startMs,endMs};
}
export async function verifyRecordingCitation(runtime:PostgresRuntime,learnerId:string,id:string,citation:RecordingCitation){
 const rows=await runtime.withTenant({learnerId},tx=>tx.query<{text:string}>(`SELECT s.text_content AS text FROM course_session_slices s JOIN classroom_records r ON r.id=s.session_id AND r.workspace_id=s.workspace_id AND r.learner_id=s.learner_id WHERE r.id=$1 AND r.learner_id=$2 AND s.start_ms=$3 AND s.end_ms=$4 AND s.state='ready' LIMIT 33`,[id,learnerId,citation.startMs,citation.endMs]));
 if(rows.rows.length>32||!rows.rows.some(row=>createHash('sha256').update(row.text).digest('hex')===citation.hash))throw Error('source_stale');
}
type PlaybackPorts={read:(runtime:PostgresRuntime,learnerId:string,id:string)=>Promise<{title:string}>;prepare:typeof prepareRecordingPlayback;prepareNative?:typeof prepareNativeRecordingPlayback;verifyCitation?:typeof verifyRecordingCitation;url:typeof courseMediaUrl};
const playbackPorts:PlaybackPorts={read:(runtime,learnerId,id)=>createClassroomStore(runtime).read(learnerId,id),prepare:prepareRecordingPlayback,prepareNative:prepareNativeRecordingPlayback,verifyCitation:verifyRecordingCitation,url:courseMediaUrl};
export async function recordingPlayback(request:Request,runtime:PostgresRuntime,learnerId:string,id:string,ports:PlaybackPorts=playbackPorts){
 const urlParams=new URL(request.url),native=urlParams.searchParams.get('format')==='native',expected=request.headers.get('x-expected-learner-id');
 if(expected!==null&&expected!==learnerId||native&&expected===null)throw Error('learner_changed');
 const citation=parseRecordingCitation(urlParams,native);
 // Every link issuance checks current ownership; the object remains private.
 const record=await ports.read(runtime,learnerId,id);
 if(citation){if(!ports.verifyCitation)throw Error('source_stale');await ports.verifyCitation(runtime,learnerId,id,citation);}
 const range=request.headers.get('range')??undefined;if(range&&!/^bytes=(?:\d+-\d*|-\d+)$/.test(range))return new Response(null,{status:416});
 const identity=learnerId+':'+id,sourceKey=identity+':source';
 let preparing=pending.get(sourceKey);if(!preparing){preparing=ports.prepare(runtime,learnerId,id,AbortSignal.timeout(150000)).finally(()=>pending.delete(sourceKey));pending.set(sourceKey,preparing);}
 let result=await preparing;request.signal.throwIfAborted();
 if(native&&!result.key.endsWith('.m4a')){
  if(!ports.prepareNative)throw Error('recording_native_unavailable');
  const base=result,nativeKey=identity+':native:'+base.key;
  let converting=pending.get(nativeKey);if(!converting){converting=ports.prepareNative(runtime,learnerId,id,base,AbortSignal.timeout(360000)).finally(()=>pending.delete(nativeKey));pending.set(nativeKey,converting);}
  result=await converting;
 }
 const {key,durationMs}=result;
 await ports.read(runtime,learnerId,id);if(citation)await ports.verifyCitation!(runtime,learnerId,id,citation);request.signal.throwIfAborted();
 const url=await ports.url(key,{expiresIn:Math.max(3600,Math.ceil(durationMs/1000)+1800),filename:record.title+'.'+key.split('.').at(-1),download:new URL(request.url).searchParams.get('download')==='1'});
 return new Response(null,{status:307,headers:{location:url,'cache-control':'private, no-store',vary:'Cookie','referrer-policy':'no-referrer',...(expected!==null?{'x-sushua-learner-id':learnerId}:{}),...(citation?{'x-sushua-citation-hash':citation.hash,'x-sushua-citation-start':String(citation.startMs),'x-sushua-citation-end':String(citation.endMs)}:{})}});
}
