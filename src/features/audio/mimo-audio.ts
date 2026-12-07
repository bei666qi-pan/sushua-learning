import {providerEnvironment} from '../ai/provider-settings';
import {asrTarget,asrKey} from '../ai/asr-config';
import {capacityFetch} from '../capacity/provider-fetch';
import {normalizedWavDuration} from './audio-wav';
import type {AudioTranscript} from './audio-transcript';
import {recordLatency} from '../observability/latency-trace';
import {readSse} from '../tutoring/teacher-stream';
import {cleanAsrText} from './asr-text';
import type {AudioSourceLanguage} from './source-language';
export function audioModelEnvironment(){const env=providerEnvironment();return {env,primary:asrTarget(env)};}
export function audioTranscriptionTarget(context:ReturnType<typeof audioModelEnvironment>){
 const target=asrTarget(context.env);return {provider:target.provider,model:target.model};
}
export function audioApiKey(){return asrKey(providerEnvironment());}
export async function transcribeMimoAudio(input:{wav:Buffer;apiKey:string;aiConsent:boolean;signal?:AbortSignal;sourceLanguage?:AudioSourceLanguage;onText?:(text:string)=>Promise<void>},deps:{fetch?:typeof fetch;timeoutMs?:number;env?:Readonly<Record<string,string|undefined>>;timed?:boolean}={}):Promise<AudioTranscript>{
 if(!input.aiConsent)throw Error('asr_consent_required');input.signal?.throwIfAborted();
 const durationMs=normalizedWavDuration(input.wav,60000);
 const env=deps.env??providerEnvironment(),target=asrTarget(env,'mimo');
 if(!input.apiKey||input.apiKey.length>4096||/\s/.test(input.apiKey))throw Error('asr_config_invalid');
 const timed=deps.timed!==false,model='mimo-v2.5-asr';
 const audio={type:'input_audio',input_audio:{data:'data:audio/wav;base64,'+input.wav.toString('base64')}};
 if(JSON.stringify(audio).length>10*1024*1024)throw Error('audio_size_exceeded');
 // Official ASR returns text. Its containing window is known from the decoded PCM;
 // a text model must never generate sentence alignment for long-running imports.
 const content=[audio];
 const timeout=AbortSignal.timeout(deps.timeoutMs??180000),signal=input.signal?AbortSignal.any([input.signal,timeout]):timeout;
 const started=performance.now();let firstText=false;
 try{
  const response=await (deps.fetch??capacityFetch('mimo'))(target.baseUrl+'/chat/completions',{method:'POST',redirect:'error',headers:{'api-key':input.apiKey,'content-type':'application/json'},body:JSON.stringify({model,messages:[{role:'user',content}],stream:true,asr_options:{language:input.sourceLanguage==='zh'||input.sourceLanguage==='en'?input.sourceLanguage:'auto'}}),signal});
  if(!response.ok){await response.body?.cancel();throw Error(`asr_http_error:${response.status}`);}
  if(!response.body)throw Error('asr_output_invalid');
  let text='',requestId='',preview='';
  if(response.headers.get('content-type')?.includes('text/event-stream')){
   let stopped=false,size=0;
   for await(const packet of readSse(response.body,signal)){
    if(packet==='[DONE]')break;
    size+=Buffer.byteLength(packet);if(size>4*1024*1024)throw Error('asr_output_invalid');
    let body;try{body=JSON.parse(packet);}catch{throw Error('asr_output_invalid');}
    if(body.error)throw Error('asr_output_invalid');
    if(typeof body.id==='string'&&body.id){if(requestId&&requestId!==body.id)throw Error('asr_output_invalid');requestId=body.id;}
    const choice=body.choices?.[0];if(!choice)continue;
    const delta=choice.delta?.content;
    if(delta!==undefined&&delta!==null&&typeof delta!=='string')throw Error('asr_output_invalid');
    if(delta){if(stopped||text.length+delta.length>64000)throw Error('asr_output_invalid');text+=delta;
     const visible=cleanAsrText(text,true);
     if(visible&&visible!==preview){preview=visible;if(!firstText){firstText=true;recordLatency('parse.asr.first_text',{durationMs:performance.now()-started,outcome:'ok',provider:'mimo',model});}await input.onText?.(visible);}
    }
    if(choice.finish_reason){
     if(choice.finish_reason!=='stop')throw Object.assign(Error('asr_output_invalid'),{asrReceipt:{requestId,finishReason:choice.finish_reason}});
     stopped=true;
    }
   }
   if(!stopped||!requestId)throw Error('asr_output_invalid');
  }else{
  // Some compatible gateways return a complete JSON response even for stream=true.
  const reader=response.body.getReader();let size=0;const parts:Uint8Array[]=[];
  try{while(true){signal.throwIfAborted();const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>4*1024*1024)throw Error('asr_output_invalid');parts.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
  const body=JSON.parse(Buffer.concat(parts).toString('utf8')),choice=body.choices?.[0];
  if(!choice||typeof body.id!=='string'||!body.id)throw Error('asr_output_invalid');
  requestId=body.id;
  if(choice.finish_reason!=='stop')throw Object.assign(Error('asr_output_invalid'),{asrReceipt:{requestId,finishReason:choice.finish_reason}});
  if(typeof choice.message?.content!=='string')throw Error('asr_output_invalid');
  text=choice.message.content;
  }
  text=cleanAsrText(text);
  if(timed&&!text)throw Error('asr_no_speech');
  return {provider:'mimo',model,requestId,durationMs,text,segments:timed?[{text,startMs:0,endMs:durationMs}]:[]};
 }catch(error){if(input.signal?.aborted)throw Error('asr_cancelled');if(timeout.aborted)throw Error('asr_timeout');if(error instanceof Error&&/^asr_/.test(error.message))throw error;throw Error('asr_connection_failed');}
}
