'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {browserVisitSource} from '@/features/engagement/visit-source';
/** Establish the HttpOnly identity once before parallel startup reads can create guests. */
export function createLearningFetch(fetcher:typeof fetch,onReady?:()=>void,readSource=browserVisitSource):typeof fetch{
 let ready=false,pending:Promise<Response>|undefined;
 return async(input,init)=>{
  if(!ready){
   pending??=(()=>{let source:string|null=null;try{source=readSource();}catch{/* Observation must not block learning. */}
    return fetcher('/api/v1/ai-consent',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),...(source?{headers:{'x-sushua-visit-source':source}}:{})});})().then(async response=>{
    if(!response.ok){const body=await response.json().catch(()=>null);throw Object.assign(Error(body?.error?.message??'暂时无法确认学习身份，请重试。'),{code:body?.error?.code});}
    ready=true;onReady?.();return response;
   }).finally(()=>{pending=undefined;});
   const response=await pending;
   if(String(input)==='/api/v1/ai-consent'&&(!init?.method||init.method==='GET'))return response.clone();
  }
  init?.signal?.throwIfAborted();
  return fetcher(input,init);
 };
}
export const learningFetch=createLearningFetch((input,init)=>fetch(input,init),()=>{
 if(typeof window!=='undefined')window.dispatchEvent(new Event('sushua:identity-ready'));
});
