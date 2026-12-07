import {recordProviderRateLimit} from '../capacity/provider-metrics';
import {acquireProviderPermit} from '../capacity/provider-lease';
import WebSocket,{type ClientOptions} from 'ws';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {asrInitialFrame,asrAudioFrame,parseAsrFrame} from './seed-asr-protocol';
import {normalizedWavDuration} from './audio-wav';

export const SEED_ASR_ENDPOINT='wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream';
export const SEED_ASR_RESOURCE='volc.seedasr.sauc.duration';
import type {AudioTranscript} from './audio-transcript';
export type {AudioTranscript} from './audio-transcript';
type Input={wav:Buffer;apiKey:string;aiConsent:boolean;signal?:AbortSignal};
type Dependencies={connect?:(url:string,options:ClientOptions)=>WebSocket};

/** Worker-only adapter. WAV must already be scanned and normalized to mono 16kHz PCM16.
 * No automatic retry: a disconnected paid stream must not silently start another billable run.
 */
export async function transcribeSeedAsr(input:Input,deps:Dependencies={}):Promise<AudioTranscript>{
 if(!input.aiConsent)throw new Error('asr_consent_required');
 input.signal?.throwIfAborted();
 const durationMs=normalizedWavDuration(input.wav);
 if(!input.apiKey||input.apiKey.length>512||/[\s\r\n]/.test(input.apiKey))throw new Error('asr_config_invalid');
 const permit=deps.connect?undefined:await acquireProviderPermit('volcano',input.signal,durationMs+120000);
 if(permit)input={...input,signal:permit.signal};
 const requestId=randomUUID();
 try{return await new Promise<AudioTranscript>((resolve,reject)=>{
  let socket:WebSocket|undefined,finished=false,started=false,audioSent=false;
  const stop=new AbortController();
  const timeout=setTimeout(()=>finish(new Error('asr_timeout')),durationMs+120000);
  const abort=()=>finish(new Error('asr_cancelled'));
  function finish(error?:Error,result?:AudioTranscript){
   if(finished)return;finished=true;clearTimeout(timeout);stop.abort();input.signal?.removeEventListener('abort',abort);
   socket?.terminate();if(error)reject(error);else if(result)resolve(result);
  }
  async function send(frame:Buffer){
   if(finished||!socket)throw new Error('asr_cancelled');
   await new Promise<void>((ok,fail)=>socket!.send(frame,error=>error?fail(new Error('asr_send_failed')):ok()));
  }
  async function sendAudio(){
   const chunkSize=6400;let sequence=2;
   for(let start=0;start<input.wav.length;start+=chunkSize){
    stop.signal.throwIfAborted();const last=start+chunkSize>=input.wav.length;
    await send(asrAudioFrame(input.wav.subarray(start,start+chunkSize),sequence++,last));
    if(last)audioSent=true;else await delay(200,undefined,{signal:stop.signal});
   }
  }
  input.signal?.addEventListener('abort',abort,{once:true});
  if(input.signal?.aborted){abort();return;}
  try{
   socket=(deps.connect??((url,options)=>new WebSocket(url,options)))(SEED_ASR_ENDPOINT,{
    headers:{'X-Api-Key':input.apiKey,'X-Api-Resource-Id':SEED_ASR_RESOURCE,'X-Api-Request-Id':requestId,'X-Api-Connect-Id':requestId,'X-Api-Sequence':'-1'},
    handshakeTimeout:10000,maxPayload:4*1024*1024,followRedirects:false,perMessageDeflate:false,
   });
   socket.on('error',()=>finish(new Error('asr_connection_failed')));
   socket.on('unexpected-response',(_request,response)=>{response.resume();if(response.statusCode===429&&!deps.connect)void recordProviderRateLimit('volcano');finish(new Error(`asr_http_error:${response.statusCode??0}`));});
   socket.on('close',()=>finish(new Error('asr_connection_closed')));
   socket.on('open',()=>void send(asrInitialFrame(requestId)).catch(()=>finish(new Error('asr_send_failed'))));
   socket.on('message',(data,isBinary)=>{
    if(finished)return;
    try{
     if(!isBinary)throw new Error('asr_protocol_invalid');
     const frame=parseAsrFrame(Buffer.isBuffer(data)?data:Buffer.from(data as ArrayBuffer));
     if(frame.final){
      if(!audioSent)throw new Error('asr_incomplete_audio');
      finish(undefined,transcript(frame.payload,requestId,durationMs));
     }else if(!started){started=true;void sendAudio().catch(()=>finish(new Error('asr_send_failed')));}
    }catch(error){finish(error instanceof Error?error:new Error('asr_protocol_invalid'));}
   });
  }catch{finish(new Error('asr_connection_failed'));}
 });}finally{await permit?.release();}
}
function transcript(payload:Record<string,unknown>,requestId:string,durationMs:number):AudioTranscript{
 const result=payload.result as {text?:unknown;utterances?:unknown}|undefined;
 if(!result||typeof result.text!=='string'||!result.text.trim())throw new Error('asr_no_speech');
 if(!Array.isArray(result.utterances)||!result.utterances.length||result.utterances.length>10000)throw new Error('asr_timestamps_missing');
 let previous=0;
 const segments=result.utterances.map((row:unknown)=>{
  const s=row as {text?:unknown;start_time?:unknown;end_time?:unknown};
  if(!s||typeof s.text!=='string'||!s.text.trim()||typeof s.start_time!=='number'||typeof s.end_time!=='number'
   ||!Number.isSafeInteger(s.start_time)||!Number.isSafeInteger(s.end_time)||s.start_time<previous||s.end_time<=s.start_time||s.end_time>durationMs+1000)throw new Error('asr_timestamps_invalid');
  previous=s.start_time;return {text:s.text.trim(),startMs:s.start_time,endMs:s.end_time};
 });
 return {provider:'volcano',model:SEED_ASR_RESOURCE,requestId,durationMs,text:result.text.trim(),segments};
}
