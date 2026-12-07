import {currentGenerationLocale} from '@/i18n/generation';
import {primaryModelTarget,modelApiKey} from '@/features/ai/model-routing-config';
import {capacityFetch} from '@/features/capacity/provider-fetch';
import {readAiControl} from '@/features/ai/ai-control';
export async function synthesizeCourseSpeech(text:string,env:Readonly<Record<string,string|undefined>>,send:typeof fetch=fetch,signal?:AbortSignal,voice?:string){
 const locale=currentGenerationLocale();
 if((locale==='zh-CN'||locale==='en')&&primaryModelTarget(env).provider==='mimo')return synthesizeMimoSpeech(text,env,send,signal,voice);
 const key=env.MINIMAX_TTS_API_KEY?.trim()||env.MINIMAX_API_KEY?.trim();if(!key)throw Error('tts_not_configured');if(!text.trim()||text.length>3000)throw Error('tts_text_too_long');
 const control=readAiControl('course.tts',1024,120000);const endpoint=env.MINIMAX_TTS_BASE_URL??'https://api.minimaxi.com/v1/t2a_v2';
 const voices={
  'zh-CN':{language:'Chinese',voice:voice??env.MINIMAX_TTS_VOICE_A??'female-shaonv'},
  'zh-Hant':{language:'Chinese',voice:env.MINIMAX_TTS_TRADITIONAL_CHINESE_VOICE??voice??env.MINIMAX_TTS_VOICE_A??'female-shaonv'},
  en:{language:'English',voice:voice?(env.MINIMAX_TTS_ENGLISH_VOICE_B??'English_Gentle-voiced_man'):(env.MINIMAX_TTS_ENGLISH_VOICE??'English_expressive_narrator')},
  ja:{language:'Japanese',voice:voice?(env.MINIMAX_TTS_JAPANESE_VOICE_B??'Japanese_IntellectualSenior'):(env.MINIMAX_TTS_JAPANESE_VOICE??'Japanese_CalmLady')},
  ko:{language:'Korean',voice:voice?(env.MINIMAX_TTS_KOREAN_VOICE_B??'Korean_CalmGentleman'):(env.MINIMAX_TTS_KOREAN_VOICE??'Korean_CalmLady')},
  es:{language:'Spanish',voice:voice?(env.MINIMAX_TTS_SPANISH_VOICE_B??'Spanish_RationalMan'):(env.MINIMAX_TTS_SPANISH_VOICE??'Spanish_Narrator')},
 } as const;
 const selected=voices[locale];
 const response=await (send===fetch?capacityFetch('minimax'):send)(endpoint,{method:'POST',headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify({model:env.MINIMAX_TTS_MODEL??'speech-02-turbo',text,stream:false,output_format:'hex',language_boost:selected.language,voice_setting:{voice_id:selected.voice,speed:1,vol:1,pitch:0},audio_setting:{sample_rate:32000,bitrate:128000,format:'mp3',channel:1}}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(control.timeoutMs)]):AbortSignal.timeout(control.timeoutMs)});
 if(!response.ok)throw Error('tts_provider_failed');const body=await response.json();const hex=body.data?.audio;if(body.base_resp?.status_code!==0||typeof hex!=='string'||hex.length<100||hex.length>40000000||!/^[0-9a-f]+$/i.test(hex)||hex.length%2)throw Error('tts_provider_failed');return {audio:Buffer.from(hex,'hex'),usage:{characters:body.extra_info?.usage_characters??text.length,durationMs:body.extra_info?.audio_length??null,requestId:body.trace_id??null,model:env.MINIMAX_TTS_MODEL??'speech-02-turbo'}};
}

async function synthesizeMimoSpeech(text:string,env:Readonly<Record<string,string|undefined>>,send:typeof fetch,signal?:AbortSignal,voice?:string){
 const target=primaryModelTarget(env),key=modelApiKey(env,'mimo');if(!key)throw Error('tts_not_configured');if(!text.trim()||text.length>3000)throw Error('tts_text_too_long');
 const control=readAiControl('course.tts',1024,120000),model='mimo-v2.5-tts';
 const response=await (send===fetch?capacityFetch('mimo'):send)(target.baseUrl+'/chat/completions',{method:'POST',redirect:'error',headers:{'api-key':key,'content-type':'application/json'},body:JSON.stringify({model,messages:[{role:'assistant',content:text}],audio:{format:'mp3',voice:voice==='male-qn-qingse'?env.MIMO_TTS_VOICE_B??'苏打':env.MIMO_TTS_VOICE_A??'冰糖'},stream:false}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(control.timeoutMs)]):AbortSignal.timeout(control.timeoutMs)});
 if(!response.ok){await response.body?.cancel();throw Error('tts_provider_failed');}
 if(!response.body)throw Error('tts_provider_failed');const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
 try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>40_000_000)throw Error('tts_provider_failed');parts.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
 const body=JSON.parse(Buffer.concat(parts).toString('utf8')),encoded=body.choices?.[0]?.message?.audio?.data;
 if(typeof encoded!=='string'||encoded.length<100||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)||body.choices?.[0]?.finish_reason!=='stop')throw Error('tts_provider_failed');
 return {audio:Buffer.from(encoded,'base64'),usage:{characters:text.length,durationMs:null,requestId:body.id??null,model,provider:'mimo',tokens:body.usage}};
}
