import {isAudioMedia} from '../uploads/file-policy';
import {createHash} from 'node:crypto';
import type {DocumentParseTarget} from '../documents/document-parse';
import type {AudioTranscript} from './audio-transcript';
export const AUDIO_PARSER_VERSION='minimax-asr-time-v1';
export const SUBTITLE_PARSER_VERSION='ffmpeg-subtitle-v1';
export type AudioParsePath='subtitle_fast'|'ffmpeg_asr';
export function audioSourceHash(text:string,range:readonly number[],sourceSha256:string,parserVersion=AUDIO_PARSER_VERSION){
 return createHash('sha256').update(JSON.stringify(['audio-time-v1',parserVersion,text,range,sourceSha256])).digest('hex');
}
export function createAudioDocumentIr(target:DocumentParseTarget,transcript:AudioTranscript,routing?:{path?:AudioParsePath;fallbackReason?:string}){
 if(!isAudioMedia(target.mimeType)||!transcript.segments.length||transcript.segments.length>10000||!Number.isSafeInteger(transcript.durationMs)||transcript.durationMs<1)throw new Error('invalid_audio_source');
 const parser=transcript.provider==='ffmpeg'?{name:'ffmpeg-subtitle',version:SUBTITLE_PARSER_VERSION}
  :transcript.provider==='mixed'?{name:'audio-asr',version:'audio-asr-routing-v1'}:transcript.provider==='mimo'?{name:'mimo-audio',version:'mimo-audio-time-v1'}:transcript.provider==='minimax'?{name:'minimax-asr',version:AUDIO_PARSER_VERSION}:{name:'seed-asr',version:'seed-asr-time-v1'};
 const path=routing?.path??(transcript.provider==='ffmpeg'?'subtitle_fast':'ffmpeg_asr');
 let previous=0;
 const blocks=transcript.segments.map((segment,index)=>{
  if(!segment.text.trim()||!Number.isSafeInteger(segment.startMs)||!Number.isSafeInteger(segment.endMs)||segment.startMs<previous||segment.endMs<=segment.startMs||segment.endMs>transcript.durationMs+1000)throw new Error('invalid_audio_source');
  previous=segment.startMs;const sourceTimeRangeMs:[number,number]=[segment.startMs,segment.endMs];
  return {blockId:`audio-${index+1}`,blockType:'text',text:segment.text,markdown:segment.text,bbox:[0,0,1,1],readingOrder:index,
   // The provider does not report calibrated ASR confidence. Require review, never invent it.
   confidence:0,sourceTimeRangeMs,sourceHash:audioSourceHash(segment.text,sourceTimeRangeMs,target.sourceSha256,parser.version)};
 });
 return {schemaVersion:'sushua.document-ir.v1',document:{id:target.documentId,workspaceId:target.workspaceId,documentVersionId:target.documentVersionId,
  source:{assetId:target.sourceAssetId,objectKey:target.sourceObjectKey,sha256:target.sourceSha256,sizeBytes:target.sizeBytes,mimeType:target.mimeType},
  parseConfig:target.parseConfig,parser,
  routing:{mode:'audio',path,durationMs:transcript.durationMs,provider:transcript.provider,model:transcript.model,confidenceStatus:'unmeasured',...(transcript.recognitions?{recognitions:transcript.recognitions}:{}),...(routing?.fallbackReason?{fallbackReason:routing.fallbackReason}:{})},
  pages:[{pageNumber:1,width:1,height:1,blocks}],
 }};
}
