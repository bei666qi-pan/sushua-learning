import {measureLatency,recordLatency} from '../observability/latency-trace';
import {createHash} from 'node:crypto';import {normalizedWavDuration} from './audio-wav';
import {transcribeMinimaxAsr,MINIMAX_ASR_MODEL} from './minimax-asr-client';
import {audioModelEnvironment,audioTranscriptionTarget} from './mimo-audio';
import {transcribeAudio} from './asr-router';
import {asrTarget,type AsrEnvironment} from '../ai/asr-config';
import type {AudioTranscript} from './audio-transcript';
import {currentAudioSourceLanguage} from './source-language-server';
import type {AudioSourceLanguage} from './source-language';
export async function transcribeMediaWav(input:{wav:Buffer;apiKey:string;aiConsent:boolean;signal?:AbortSignal;sourceLanguage?:AudioSourceLanguage;onText?:(text:string,startMs:number,durationMs:number)=>Promise<void>},options:{read?(key:string):Promise<string>;write?(key:string,value:string):Promise<void>;recognize?:typeof transcribeMinimaxAsr;env?:AsrEnvironment}={}):Promise<AudioTranscript>{
 if(!input.aiConsent)throw Error('asr_consent_required');input.signal?.throwIfAborted();const durationMs=normalizedWavDuration(input.wav);
 input={...input,sourceLanguage:input.sourceLanguage??currentAudioSourceLanguage()};
 let data:Buffer=Buffer.alloc(0);for(let offset=12;offset+8<=input.wav.length;){const size=input.wav.readUInt32LE(offset+4);if(input.wav.toString('ascii',offset,offset+4)==='data'){data=input.wav.subarray(offset+8,offset+8+size);break;}offset+=8+size+size%2;}
 const context=options.env?{env:options.env,primary:asrTarget(options.env)}:options.recognize?undefined:audioModelEnvironment();
 const {provider,model}=context&&input.sourceLanguage?asrTarget(context.env,'minimax'):context?audioTranscriptionTarget(context):{provider:'minimax' as const,model:MINIMAX_ASR_MODEL};
 const recognize:(value:Parameters<typeof transcribeAudio>[0])=>Promise<AudioTranscript>=options.recognize??(value=>transcribeAudio(value,{env:context!.env}));
 const segments:AudioTranscript['segments']=[],recognitions:NonNullable<AudioTranscript['recognitions']>=[],requests:string[]=[];
 for(let start=0;start<data.length;start+=60000*32){
  input.signal?.throwIfAborted();const bytes=data.subarray(start,start+60000*32),header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(bytes.length+36,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(bytes.length,40);
  const chunkDurationMs=Math.ceil(bytes.length/32),wav=Buffer.concat([header,bytes]);
  const hash=(prefix:string)=>createHash('sha256').update(prefix).update(wav).digest('hex');
  const legacyKey=hash(context?'asr:timestamps-v2:':`${provider}:${model}:timestamps-v1:`);
  const key=input.sourceLanguage?hash(`asr:timestamps-v3:${input.sourceLanguage}:`):legacyKey;
  const keys=context?[key,...(key!==legacyKey?[legacyKey]:[]),...['mimo:mimo-v2.5-asr:','minimax:asr-1.0:'].map(prefix=>hash(prefix+'timestamps-v1:'))]:[key];
  let transcript:AudioTranscript|undefined,silent=false,uncertain=false;
  // Completed windows survive a provider switch; never repeat paid recognition merely to relabel it.
  for(const cachedKey of keys){try{const cached=JSON.parse(await options.read?.(cachedKey)??'null');
   if(cached?.kind==='sent'&&cached.durationMs===chunkDurationMs)uncertain=true;
   if((!input.sourceLanguage||cachedKey===key)&&validCheckpoint(cached,chunkDurationMs,!!context)){transcript=cached;break;}
   if((!input.sourceLanguage||cachedKey===key)&&cached?.kind==='no_speech'&&((cached.provider==='mimo'&&cached.model==='mimo-v2.5-asr')||(cached.provider==='minimax'&&cached.model===MINIMAX_ASR_MODEL))&&cached.durationMs===chunkDurationMs){silent=true;break;}
  }catch(error){if(error instanceof SyntaxError)throw Error('asr_cache_invalid');const status=(error as {$metadata?:{httpStatusCode?:number}})?.$metadata?.httpStatusCode;if(status!==404&&!(error instanceof Error&&['missing','NoSuchKey','NotFound','storage_object_not_found'].includes(error.message)))throw error;}}
  if(silent||transcript)recordLatency('parse.asr.cache_hit',{durationMs:0,outcome:'ok',provider:transcript?.provider??provider,model:transcript?.model??model});
  if(silent)continue;
  if(uncertain&&!transcript)throw Error('asr_outcome_unknown');
  if(!transcript){await options.write?.(key,JSON.stringify({kind:'sent',provider,model,durationMs:chunkDurationMs}));try{recordLatency('parse.asr.input',{durationMs:0,requestBytes:wav.length,provider,model});transcript=await measureLatency('parse.asr.request',()=>recognize({...input,wav,onText:input.onText?text=>input.onText!(text,start/32,chunkDurationMs):undefined}));}catch(error){if(!(error instanceof Error)||error.message!=='asr_no_speech')throw error;recordLatency('parse.asr.no_speech',{durationMs:0,outcome:'ok'});await options.write?.(key,JSON.stringify({kind:'no_speech',provider,model,durationMs:chunkDurationMs,attempts:(error as {asrAttempts?:unknown}).asrAttempts}));continue;}await options.write?.(key,JSON.stringify(transcript));}
  requests.push(transcript.requestId);recognitions.push({provider:transcript.provider,model:transcript.model,requestId:transcript.requestId,startMs:start/32,endMs:start/32+chunkDurationMs,...(transcript.attempts?{attempts:transcript.attempts}:{})});
  segments.push(...transcript.segments.map(s=>({...s,startMs:s.startMs+start/32,endMs:s.endMs+start/32})));
 }
 if(!segments.length)throw Error('asr_no_speech');
 const first=recognitions[0],mixed=recognitions.some(r=>r.provider!==first.provider||r.model!==first.model);
 return {provider:mixed?'mixed':first.provider as AudioTranscript['provider'],model:mixed?'multiple':first.model,requestId:requests.join(','),durationMs,text:segments.map(s=>s.text).join('\n'),segments,recognitions};
}
function validCheckpoint(value:unknown,durationMs:number,routed:boolean):value is AudioTranscript{
 if(!value||typeof value!=='object')return false;
 const t=value as AudioTranscript;
 if(!(routed?['mimo','minimax']:['minimax']).includes(t.provider)||t.model!==(t.provider==='mimo'?'mimo-v2.5-asr':MINIMAX_ASR_MODEL)||t.durationMs!==durationMs||typeof t.requestId!=='string'||!t.requestId.trim()||typeof t.text!=='string'||!t.text.trim()||!Array.isArray(t.segments)||!t.segments.length||t.segments.length>10000)return false;
 let previous=0;
 for(const s of t.segments){if(!s||typeof s.text!=='string'||!s.text.trim()||!Number.isSafeInteger(s.startMs)||!Number.isSafeInteger(s.endMs)||s.startMs<previous||s.endMs<=s.startMs||s.endMs>durationMs+1000)return false;previous=s.startMs;}
 return t.text.replace(/\s/g,'')===t.segments.map(s=>s.text).join('').replace(/\s/g,'');
}
