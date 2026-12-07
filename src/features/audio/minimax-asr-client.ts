import {capacityFetch} from '../capacity/provider-fetch';
import {normalizedWavDuration,padNormalizedWav} from './audio-wav';
import type {AudioTranscript} from './audio-transcript';
import type {AudioSourceLanguage} from './source-language';
export const MINIMAX_ASR_ENDPOINT='https://api.minimaxi.com/v1/speech_to_text';
export const MINIMAX_ASR_MODEL='asr-1.0';
type Input={wav:Buffer;apiKey:string;aiConsent:boolean;signal?:AbortSignal;sourceLanguage?:AudioSourceLanguage};
/** Official multipart ASR. No automatic retry after a potentially billable request. */
export async function transcribeMinimaxAsr(input:Input,deps:{fetch?:typeof fetch;timeoutMs?:number}={}):Promise<AudioTranscript>{
 if(!input.aiConsent)throw Error('asr_consent_required');input.signal?.throwIfAborted();
 const durationMs=normalizedWavDuration(input.wav,500000);
 if(input.wav.length>50*1024*1024)throw Error('audio_size_exceeded');
 if(!input.apiKey||input.apiKey.length>4096||/\s/.test(input.apiKey))throw Error('asr_config_invalid');
 const transportWav=padNormalizedWav(input.wav,1000);
 const form=new FormData();form.set('model',MINIMAX_ASR_MODEL);form.set('response_format','verbose_json');form.set('stream','false');form.set('file',new Blob([new Uint8Array(transportWav)],{type:'audio/wav'}),'audio.wav');
 const timeout=AbortSignal.timeout(deps.timeoutMs??180000),signal=input.signal?AbortSignal.any([input.signal,timeout]):timeout;
 try{
  const response=await (deps.fetch??capacityFetch('minimax'))(MINIMAX_ASR_ENDPOINT,{method:'POST',headers:{authorization:`Bearer ${input.apiKey}`,...(input.sourceLanguage&&input.sourceLanguage!=='auto'?{language:input.sourceLanguage}:{})},body:form,signal,redirect:'error'});
  if(await checkResponse(response))throw Error('asr_no_speech');
  const value=await readJson(response,4*1024*1024);
  const transcript=parseTranscript(value,normalizedWavDuration(transportWav,500000));
  if(transportWav===input.wav)return transcript;
  const segments=transcript.segments.filter(s=>s.startMs<durationMs).map(s=>({...s,endMs:Math.min(s.endMs,durationMs)}));
  if(!segments.length)throw Error('asr_no_speech');
  return {...transcript,durationMs,segments,text:segments.map(s=>s.text).join('\n')};
 }catch(error){
  if(input.signal?.aborted)throw Error('asr_cancelled');if(timeout.aborted)throw Error('asr_timeout');
  if(error instanceof Error&&/^asr_(?:[a-z_]+|http_error:\d{3}|provider_error:\d{1,10})$/.test(error.message))throw error;
  throw Error('asr_connection_failed');
 }
}
async function readJson(response:Response,limit:number):Promise<unknown>{
 if(!response.body)throw Error('asr_output_invalid');
 const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
 try{while(true){const row=await reader.read();if(row.done)break;size+=row.value.byteLength;if(size>limit){await reader.cancel();throw Error('asr_output_invalid');}parts.push(row.value);}}finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw Error('asr_output_invalid');}
}
async function checkResponse(response:Response){
 if(response.ok)return;
 // MiniMax also reports confirmed no-speaker audio as HTTP 422 / code 711.
 // Other 422 responses (including malformed payloads) must remain failures.
 if(response.status===422){
  let value:unknown;try{value=await readJson(response,16384);}catch{/* Keep the HTTP failure below. */}
  const row=value as {type?:unknown;request_id?:unknown;error?:{type?:unknown;message?:unknown;http_code?:unknown}}|undefined;
  if(row?.type==='error'&&typeof row.request_id==='string'&&row.request_id.trim()&&row.request_id.length<=512
   &&row.error?.type==='unprocessable_entity_error'&&row.error.http_code==='422'
   &&typeof row.error.message==='string'&&/^No clear speaker was detected\b.*\(711\)\s*$/i.test(row.error.message))return row.request_id;
 }else await response.body?.cancel();
 throw Error(`asr_http_error:${response.status}`);
}
function parseTranscript(value:unknown,durationMs:number):AudioTranscript{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('asr_output_invalid');
 const p=value as Record<string,unknown>,base=p.base_resp as {status_code?:unknown}|undefined;
 if(base&&typeof base.status_code==='number'&&base.status_code!==0)throw Error(`asr_provider_error:${base.status_code}`);
 if(typeof p.text!=='string')throw Error('asr_output_invalid');
 if(typeof p.duration!=='number'||!Number.isFinite(p.duration)||Math.abs(p.duration*1000-durationMs)>1000)throw Error('asr_duration_mismatch');
 if(!p.text.trim()){
  const emptySegments=Array.isArray(p.segments)&&p.segments.length===0;
  // MiniMax omits segments entirely for a confirmed zero-speaker recording.
  if(typeof p.trace_id!=='string'||!p.trace_id.trim()||p.trace_id.length>512
    ||!(emptySegments||(p.segments===undefined&&p.n_speakers===0)))throw Error('asr_output_invalid');
  throw Error('asr_no_speech');
 }
 if(!Array.isArray(p.segments)||!p.segments.length)throw Error('asr_timestamps_missing');
 if(p.segments.length>10000||typeof p.trace_id!=='string'||!p.trace_id.trim()||p.trace_id.length>512)throw Error('asr_output_invalid');
 let previous=0;
 const segments=p.segments.map((value:unknown)=>{
  const s=value as {text?:unknown;start?:unknown;end?:unknown};
  if(!s||typeof s.text!=='string'||!s.text.trim()||typeof s.start!=='number'||typeof s.end!=='number'||!Number.isFinite(s.start)||!Number.isFinite(s.end))throw Error('asr_timestamps_invalid');
  const startMs=Math.round(s.start*1000),endMs=Math.round(s.end*1000);
  if(startMs<previous||endMs<=startMs||endMs>durationMs+1000)throw Error('asr_timestamps_invalid');previous=startMs;
  return {text:s.text.trim(),startMs,endMs};
 });
 const compact=(text:string)=>text.replace(/\s/g,'');
 if(compact(segments.map(s=>s.text).join(''))!==compact(p.text))throw Error('asr_text_mismatch');
 return {provider:'minimax',model:MINIMAX_ASR_MODEL,requestId:p.trace_id,durationMs,text:p.text.trim(),segments};
}
/** Short classroom slice. Plain JSON, no timestamps, no automatic retry. */
export async function transcribeMinimaxSlice(input:Input,deps:{fetch?:typeof fetch;timeoutMs?:number}={}):Promise<{text:string;requestId:string}>{
 if(!input.aiConsent)throw Error('asr_consent_required');input.signal?.throwIfAborted();
 normalizedWavDuration(input.wav,20000);
 if(!input.apiKey||input.apiKey.length>4096||/\s/.test(input.apiKey))throw Error('asr_config_invalid');
 const transportWav=padNormalizedWav(input.wav,1000);
 const form=new FormData();form.set('model',MINIMAX_ASR_MODEL);form.set('response_format','json');form.set('stream','false');form.set('file',new Blob([new Uint8Array(transportWav)],{type:'audio/wav'}),'audio.wav');
 const timeout=AbortSignal.timeout(deps.timeoutMs??20000),signal=input.signal?AbortSignal.any([input.signal,timeout]):timeout;
 try{
  const response=await (deps.fetch??capacityFetch('minimax'))(MINIMAX_ASR_ENDPOINT,{method:'POST',headers:{authorization:`Bearer ${input.apiKey}`,...(input.sourceLanguage&&input.sourceLanguage!=='auto'?{language:input.sourceLanguage}:{})},body:form,signal,redirect:'error'});
  const noSpeaker=await checkResponse(response);
  if(noSpeaker)return {text:'',requestId:noSpeaker};
  const value=await readJson(response,1024*1024);
  return parseSlice(value);
 }catch(error){
  if(input.signal?.aborted)throw Error('asr_cancelled');if(timeout.aborted)throw Error('asr_timeout');
  if(error instanceof Error&&/^asr_(?:[a-z_]+|http_error:\d{3}|provider_error:\d{1,10})$/.test(error.message))throw error;
  throw Error('asr_connection_failed');
 }
}
function parseSlice(value:unknown){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('asr_output_invalid');
 const row=value as Record<string,unknown>,base=row.base_resp as {status_code?:unknown}|undefined;
 if(base&&typeof base.status_code==='number'&&base.status_code!==0)throw Error(`asr_provider_error:${base.status_code}`);
 if(typeof row.text!=='string'||typeof row.trace_id!=='string'||!row.trace_id.trim()||row.trace_id.length>512)throw Error('asr_output_invalid');
 return {text:row.text.trim().slice(0,2000),requestId:row.trace_id};
}
