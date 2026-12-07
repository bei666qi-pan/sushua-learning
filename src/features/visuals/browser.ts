'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {visualMedia,type VisualResult} from './model';
export async function visualRequest<T>(path:string,body?:unknown,learnerId?:string,key?:string,signal?:AbortSignal):Promise<T>{
 const response=await fetch('/api/v1/visuals'+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([AbortSignal.timeout(30000),...(signal?[signal]:[])]),...(body!==undefined?{method:'POST',body:JSON.stringify(body)}:{}),headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...(learnerId?{'x-expected-learner-id':learnerId}:{}),...(key?{'idempotency-key':key}:{})}});
 const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error?.message??'图解暂时无法读取，请重试。'),{code:data.error?.code});return data.data;
}
export async function ensureVisualImage(result:VisualResult){
 if(result.hasImage)return visualMedia(result.id);
 throw Error('配图尚未准备好。');
}
export async function visualExportImages(ids:string[]){
 const images:Record<string,string>={};
 for(const id of ids){const result=await visualRequest<VisualResult>('/'+id);await ensureVisualImage(result);const response=await fetch(visualMedia(id),{credentials:'same-origin',cache:'no-store'});if(!response.ok)throw Error('图解未能读取，请重试导出。');const blob=await response.blob();images[id]=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=reject;reader.readAsDataURL(blob);});}
 return images;
}
