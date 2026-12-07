import {transcriptCorrectionEnabled,transcriptCorrectionService} from './transcript-correction-server';
import {getPostgresServerRuntime} from '@/db/postgres/server';
import {isFeatureEnabled} from '@/lib/feature-flags';
import {progressiveFileSink} from '../courses/file-progressive';
import {isAudioMedia, studyFileLimit} from '../uploads/file-policy';
import {createHash} from 'node:crypto';
import type {DocumentParseTarget} from '../documents/document-parse';
import {DocumentParseError,type DocumentParser} from '../documents/document-parser';
import type {SourceObjectReader} from '../security/file-scan-handler';
import {validateObjectRef,type ObjectRef} from '../storage/storage';
import {createAudioDocumentIr} from './audio-document-ir';
import {transcribeRecording} from './recording-transcription';
import {recognizeVideo,type AudioParsePath,type TranscribeVideoResult} from './video-audio';
import {transcribeMediaWav} from './media-transcription';
import type {AudioTranscript} from './audio-transcript';

type VideoRecognizeInput={
 source:AsyncIterable<Uint8Array>;
 sizeBytes:number;
 sha256:string;
 scanStatus:string;
 signal:AbortSignal;
 transcribeWav:(wav:Buffer)=>Promise<AudioTranscript>;
};

/** Authorization must load persisted scan and consent evidence for this job.
 * This adapter is worker-only; it never accepts browser-provided scan status.
 */
export function createAudioDocumentParser(input:{
 apiKey:string|(()=>string);
 authorize(target:DocumentParseTarget):Promise<{scanStatus:string;aiConsent:boolean;learnerId?:string}>;
 reader:SourceObjectReader;
 writer:{write(ref:ObjectRef,body:Buffer,signal:AbortSignal):Promise<void>;writeCheckpoint?(ref:ObjectRef,body:Buffer,signal:AbortSignal):Promise<void>};
 transcribe?:typeof transcribeRecording;
 transcribeMedia?:typeof transcribeMediaWav;
 transcribeVideo?(input:VideoRecognizeInput):Promise<TranscribeVideoResult&{sourceSha256:string}>;
}):DocumentParser{
 return {async parse(target,signal){
  const started=Date.now();
  try{
   signal.throwIfAborted();
   const prefix=`tenant/${target.workspaceId}/${target.documentId}/${target.documentVersionId}/`;
   validateObjectRef({key:target.sourceObjectKey});
   if(!isAudioMedia(target.mimeType)||!target.sourceObjectKey.startsWith(prefix)
    ||!Number.isSafeInteger(target.sizeBytes)||target.sizeBytes<1||target.sizeBytes>studyFileLimit(target.mimeType))throw new DocumentParseError('audio_source_invalid',false);
   const permission=await input.authorize(target);
   if(permission.scanStatus!=='clean')throw new DocumentParseError('audio_scan_required',false);
   if(permission.aiConsent!==true)throw new DocumentParseError('asr_consent_required',false);
   const apiKey=typeof input.apiKey==='function'?input.apiKey():input.apiKey;
   const cache=input.writer.writeCheckpoint?{
    read:async(key:string)=>{const parts:Buffer[]=[];let size=0;for await(const part of await input.reader.read({key:`${prefix}asr/${key}.json`},signal)){size+=part.byteLength;if(size>2*1024*1024)throw Error('asr_cache_invalid');parts.push(Buffer.from(part));}return Buffer.concat(parts).toString();},
    write:async(key:string,value:string)=>input.writer.writeCheckpoint!({key:`${prefix}asr/${key}.json`},Buffer.from(value),signal),
   }:undefined;
   let recognized:{sourceSha256:string;normalizedSha256?:string;transcript:AudioTranscript;path?:AudioParsePath;fallbackReason?:string};
   const progressive=isFeatureEnabled('course_progressive_learning')&&permission.learnerId?progressiveFileSink(target,permission.learnerId):undefined;
   if(target.mimeType==='video/mp4'||(!input.transcribe&&(!!progressive||target.sizeBytes>20*1024*1024))){
    if(!input.writer.writeCheckpoint)throw new DocumentParseError('audio_checkpoint_unavailable',false);
    const transcribeWav:VideoRecognizeInput['transcribeWav']=(wav,offset=0)=>{const recognize=(onText?:Parameters<typeof transcribeMediaWav>[0]['onText'])=>(input.transcribeMedia??transcribeMediaWav)({wav,apiKey,aiConsent:permission.aiConsent,signal,onText},cache);return progressive?progressive.recognize(offset,recognize):recognize();};
    const video=input.transcribeVideo??recognizeVideo;
    recognized=await video({source:await input.reader.read({key:target.sourceObjectKey},signal),sizeBytes:target.sizeBytes,sha256:target.sourceSha256,scanStatus:permission.scanStatus,signal,transcribeWav,...(progressive?{onChunk:progressive.chunk}:{})});
   }else{
    const chunks:Buffer[]=[];let size=0;
    for await(const chunk of await input.reader.read({key:target.sourceObjectKey},signal)){
     signal.throwIfAborted();size+=chunk.byteLength;if(size>target.sizeBytes)throw new DocumentParseError('audio_source_mismatch',false);chunks.push(Buffer.from(chunk));
    }
    const content=Buffer.concat(chunks);
    if(size!==target.sizeBytes||createHash('sha256').update(content).digest('hex')!==target.sourceSha256)throw new DocumentParseError('audio_source_mismatch',false);
    if(!input.transcribe&&!cache)throw Error('audio_checkpoint_unavailable');
    recognized=await (input.transcribe??transcribeRecording)({content,...permission,apiKey,signal},{cache});
   }
   await progressive?.finish(recognized.transcript.durationMs);
   signal.throwIfAborted();
   if(!progressive&&permission.learnerId&&transcriptCorrectionEnabled(permission.learnerId)){
    const actor={workspaceId:target.workspaceId,learnerId:permission.learnerId},runtime=getPostgresServerRuntime();
    const title=await runtime.withTenant(actor,async tx=>(await tx.query<{title:string}>('SELECT filename AS title FROM documents WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL',[target.documentId,target.workspaceId])).rows[0]?.title??'音视频资料');
    const service=transcriptCorrectionService(runtime,actor,{kind:'document',id:target.documentVersionId});
    const corrected=await service.correct({title,segments:recognized.transcript.segments,evidence:[{id:'title',text:title}],allowWeb:true},signal);
    recognized.transcript={...recognized.transcript,segments:corrected.segments,text:corrected.segments.map(s=>s.text).join('\n')};
    await service.journal.bindDocument(corrected.fingerprint,target.documentVersionId);
   }
   const ir=createAudioDocumentIr(target,recognized.transcript,recognized.path?{path:recognized.path,fallbackReason:recognized.fallbackReason}:{});
   logParse({path:ir.document.routing.path,parser:ir.document.parser.name,duration_ms:Date.now()-started,fallback_reason:recognized.path==='ffmpeg_asr'?recognized.fallbackReason:undefined});
   const body=Buffer.from(JSON.stringify(ir));
   const irSha256=createHash('sha256').update(body).digest('hex');
   const irObjectKey=`${prefix}ir/${irSha256}.json`;
   await input.writer.write({key:irObjectKey},body,signal);
   signal.throwIfAborted();
   return {irObjectKey,irSha256,parser:ir.document.parser.name,parserVersion:ir.document.parser.version,pageCount:1,irSchemaVersion:'sushua.document-ir.v1'};
  }catch(error){
   if(error instanceof Error&&/^energy_|^account_banned/.test(error.message))throw error;
   if(signal.aborted)throw new DocumentParseError('document_parse_cancelled',false);
   if(error instanceof DocumentParseError)throw error;
   // Do not blindly repeat a potentially paid recognition stream or expose provider errors.
   const raw=error instanceof Error?error.message:'';
   const code=/^asr_(?:provider|http)_error:\d{3,10}$/.test(raw)?raw.replace(':','_'):raw;
   throw new DocumentParseError(/^(video_no_audio|video_invalid|video_size_exceeded|video_source_mismatch|audio_duration_exceeded|audio_conversion_failed|audio_conversion_timeout|asr_no_speech|asr_output_invalid|asr_duration_mismatch|asr_text_mismatch|asr_timeout|asr_connection_failed|asr_connection_closed|asr_send_failed|asr_incomplete_audio|asr_timestamps_invalid|asr_timestamps_missing|asr_protocol_invalid|asr_(?:provider|http)_error_\d{3,10})$/.test(code)?code:'audio_parse_failed',false);
  }
 }};
}

function logParse(fields:Record<string,unknown>){
 console.log(JSON.stringify({event:'document.parse',...fields}));
}
