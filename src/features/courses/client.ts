import type {AudioSourceLanguage} from '@/features/audio/source-language';
import {learningFetch} from '@/features/auth/learning-session';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
export async function courseRequest<T>(workspaceId:string,resource='',body?:unknown,key?:string,expectedLearnerId?:string,signal?:AbortSignal,audioSourceLanguage?:AudioSourceLanguage):Promise<T>{
 const url=workspaceId?`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/course${resource?'/'+resource:''}`:'/api/v1/courses';
 let response:Response;
 try{const timeout=AbortSignal.timeout(30000);response=await learningFetch(url,{credentials:'same-origin',cache:'no-store',signal:signal?AbortSignal.any([signal,timeout]):timeout,headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...(key?{'idempotency-key':key}:{}),...(expectedLearnerId?{'x-expected-learner-id':expectedLearnerId}:{}),...(audioSourceLanguage?{'x-sushua-audio-language':audioSourceLanguage}:{})},...(body!==undefined?{method:'POST',body:JSON.stringify(body)}:{})});}catch(cause){const timeout=cause instanceof Error&&['TimeoutError','AbortError'].includes(cause.name);throw Object.assign(new Error(timeout?'连接暂时没有响应，请重试。已有草稿仍保留在此设备。':'网络暂时不可用。已有草稿仍保留在此设备，联网后可重试。'),{code:timeout?'request_timeout':'offline',cause});}
 const value=await response.json();if(!response.ok)throw Object.assign(new Error(value.error?.message??'暂时无法完成，请重试。'),{code:value.error?.code,status:response.status});return value.data;
}
export function readCourse<T>(workspaceId:string,signal:AbortSignal){return courseRequest<T>(workspaceId,'',undefined,undefined,undefined,signal);}
export async function requestCourseJob(workspaceId:string,kind:string,input:Record<string,unknown>={},key?:string,audioSourceLanguage?:AudioSourceLanguage){
 const learner=await ensureSiteAiConsent();if(!learner)throw Error('暂时无法确认学习身份，请重试。');
 if(key)return courseRequest<{id:string}>(workspaceId,'jobs',{kind,input},key,learner,undefined,audioSourceLanguage);
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(input)));
 const hash=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
 const pending=`sushua.course-job:${learner}:${workspaceId}:${kind}:${hash}`;
 let durable:string;try{durable=localStorage.getItem(pending)??crypto.randomUUID();localStorage.setItem(pending,durable);}catch{throw Error('浏览器无法保存任务进度，请检查本地存储后重试。');}
 const result=await courseRequest<{id:string}>(workspaceId,'jobs',{kind,input},durable,learner,undefined,audioSourceLanguage);
 localStorage.removeItem(pending);return result;
}
