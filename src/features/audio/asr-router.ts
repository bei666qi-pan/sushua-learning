import {providerEnvironment} from '../ai/provider-settings';
import {asrKey,asrProvider,asrTarget,type AsrEnvironment} from '../ai/asr-config';
import {normalizedWavDuration} from './audio-wav';
import {transcribeMimoAudio} from './mimo-audio';
import {transcribeMinimaxAsr,transcribeMinimaxSlice} from './minimax-asr-client';
import type {AudioTranscript,AsrAttempt} from './audio-transcript';
import type {AudioSourceLanguage} from './source-language';
import {currentAudioSourceLanguage} from './source-language-server';
type Input=Parameters<typeof transcribeMimoAudio>[0]&{sourceLanguage?:AudioSourceLanguage};
type Recognize=(input:Input)=>Promise<AudioTranscript>;
/** An explicit 429 or confirmed truncated receipt can use the backup once. */
export async function transcribeAudio(input:Input,options:{env?:AsrEnvironment;timed?:boolean;recognizeMimo?:Recognize;recognizeMinimax?:Recognize;onAttempt?:(attempt:AsrAttempt)=>Promise<void>}={}):Promise<AudioTranscript>{
 if(!input.aiConsent)throw Error('asr_consent_required');input.signal?.throwIfAborted();
 input={...input,sourceLanguage:input.sourceLanguage??currentAudioSourceLanguage()};
 const env=options.env??providerEnvironment(),primary=input.sourceLanguage?'minimax':asrProvider(env),attempts:AsrAttempt[]=[];
 for(const provider of primary==='mimo'?['mimo','minimax'] as const:['minimax'] as const){
  input.signal?.throwIfAborted();const {model}=asrTarget(env,provider),apiKey=asrKey(env,provider);
  if(!apiKey)throw Object.assign(Error('asr_config_invalid'),{asrAttempts:attempts});
  const attempt:AsrAttempt={provider,model,status:'sent'};attempts.push(attempt);await options.onAttempt?.({...attempt});
  try{
   const recognize=provider==='mimo'?(options.recognizeMimo??(value=>transcribeMimoAudio(value,{env,timed:options.timed}))):(options.recognizeMinimax??(options.timed===false?async(value:Input)=>({...await transcribeMinimaxSlice(value),provider:'minimax' as const,model:'asr-1.0',durationMs:normalizedWavDuration(value.wav),segments:[]}):transcribeMinimaxAsr));
   const result=await recognize({...input,apiKey});Object.assign(attempt,{status:result.text.trim()?'succeeded':'no_speech',requestId:result.requestId});await options.onAttempt?.({...attempt});
   return {...result,attempts};
  }catch(error){
   const limited=error instanceof Error&&error.message==='asr_http_error:429';
   const receipt=(error as {asrReceipt?:{requestId?:string;finishReason?:string}}|null)?.asrReceipt;
   const truncated=error instanceof Error&&error.message==='asr_output_invalid'
    &&typeof receipt?.requestId==='string'&&!!receipt.requestId
    &&['length','repetition_truncation'].includes(receipt.finishReason??'');
   attempt.status=limited?'rate_limited':truncated?'truncated':error instanceof Error&&error.message==='asr_no_speech'?'no_speech':'unknown';
   if(truncated)Object.assign(attempt,{requestId:receipt?.requestId,finishReason:receipt?.finishReason});
   await options.onAttempt?.({...attempt});input.signal?.throwIfAborted();
   if(provider==='mimo'&&(limited||truncated))continue;
   throw Object.assign(error instanceof Error?error:Error('asr_connection_failed'),{asrAttempts:attempts});
  }
 }
 throw Error('asr_config_invalid');
}
