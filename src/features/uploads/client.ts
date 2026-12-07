import type {AudioSourceLanguage} from '@/features/audio/source-language';
import type {Locale} from '@/i18n/locale';
import {localizedFetch as fetch,currentOutputLocale,multilingualAudioEnabled} from '@/i18n/browser';
import {trackLearningEvent} from '../analytics/tracker';
import {isAudioMedia} from './file-policy';
import {validateStudyFile} from './file-policy';
import {waitForAdmission} from '../capacity/admission-wait';
import {readRetryAfterMs} from '../capacity/retry';
/** Browser multipart transport. Reuse key for retries of the same file. */
export async function uploadWorkspaceFile(input:{outputLocale?:Locale;audioSourceLanguage?:AudioSourceLanguage|null;workspaceId:string;file:File;key:string;enhancedRecognition?:boolean;mode?:'question_bank'|'study_material'|'mixed'|'unknown';audioTranscriptionConsent?:boolean;signal?:AbortSignal;fetcher?:typeof fetch;onProgress?:(percent:number)=>void;onCapacityWait?:(waiting:boolean)=>void}){
  const fetcher=input.fetcher??fetch;
  const outputLocale=input.outputLocale??currentOutputLocale();
  const mimeType=validateStudyFile(input.file);
  trackLearningEvent('upload_started',input.key);
  const audio=isAudioMedia(mimeType);
  const hash=await crypto.subtle.digest('SHA-256',await input.file.arrayBuffer());
  const sha256=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  async function post(url:string,body:unknown,key:string){
    const send=async()=>{
    const response=await fetcher(url,{method:'POST',credentials:'same-origin',signal:input.signal,headers:{'content-type':'application/json','idempotency-key':key,'x-sushua-output-locale':outputLocale,...(audio?(input.audioSourceLanguage===null||!input.audioSourceLanguage&&!multilingualAudioEnabled()?{'x-sushua-legacy-audio':'1'}:{'x-sushua-audio-language':input.audioSourceLanguage??'auto'}):{})},body:JSON.stringify(body)});
    if(!response.ok){
      const error=await response.json().catch(()=>null);
      throw Object.assign(new Error(error?.error?.message??'上传登记失败，请重试'),{status:response.status,code:error?.error?.code,retryAfter:readRetryAfterMs(response.headers.get('retry-after'))/1000});
    }
    return (await response.json()).data;
    };
    return input.onCapacityWait?waitForAdmission(send,{signal:input.signal,onWait:input.onCapacityWait}):send();
  }
  const plan=await post('/api/v1/uploads',{workspace_id:input.workspaceId,filename:input.file.name,size:input.file.size,mime_type:mimeType,sha256,mode:input.mode??'unknown',...(input.enhancedRecognition===true?{enhanced_recognition:true}:{}),...(audio&&input.audioTranscriptionConsent!==undefined?{audio_transcription_consent:input.audioTranscriptionConsent}:{})},input.key);
  const parts:Array<{part_number:number;etag:string}>=[];
  for(const part of plan.upload.parts){
    const start=(part.part_number-1)*plan.upload.part_size_bytes;
    const response=await fetcher(part.url,{method:'PUT',credentials:'omit',signal:input.signal,body:input.file.slice(start,start+plan.upload.part_size_bytes)});
    if(!response.ok)throw new Error('文件传输失败，请重试');
    const etag=response.headers.get('etag');if(!etag)throw new Error('存储服务未返回上传凭据，请检查跨域配置');
    parts.push({part_number:part.part_number,etag});
    input.onProgress?.(Math.round(Math.min(input.file.size,start+plan.upload.part_size_bytes)/input.file.size*100));
  }
  const result=await post(`/api/v1/uploads/${plan.asset_id}/complete`,{upload_id:plan.upload.upload_id,sha256,parts},`${input.key}:complete`);
  trackLearningEvent('upload_accepted',String(plan.asset_id));
  if(typeof result.job_id==='string')trackLearningEvent('core_task_started',`upload:${plan.asset_id}`);
  return {assetId:plan.asset_id as string,documentVersionId:plan.document_version_id as string,jobId:result.job_id as string};
}

/** Start parsing the stored original; an uncertain retry keeps its request key. */
export async function reparseWorkspaceFile(input:{assetId:string;key:string;fetcher?:typeof fetch}){
 const response=await (input.fetcher??fetch)(`/api/v1/uploads/${encodeURIComponent(input.assetId)}/reparse`,{method:'POST',credentials:'same-origin',signal:AbortSignal.timeout(15000),headers:{'idempotency-key':input.key}});
 const body=await response.json();
 if(!response.ok)throw new Error(body.error?.message??'重新解析暂时无法启动，请稍后重试。');
 if(typeof body.data?.job_id!=='string'||typeof body.data?.document_version_id!=='string')throw new Error('未收到解析任务，请重试。');
 return {assetId:input.assetId,documentVersionId:body.data.document_version_id as string,jobId:body.data.job_id as string};
}
