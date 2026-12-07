'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
export function OriginalFigures({versionId,onReady}:{versionId:string;onReady?:(ready:boolean)=>void}){
 const uiText = useUiText();

 const loaded=useRef(new Set<number>());
 const [items,setItems]=useState<Array<{url:string;pageNumber:number}>>(),[failed,setFailed]=useState(false),[retry,setRetry]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();loaded.current.clear();onReady?.(false);setFailed(false);setItems(undefined);
  void fetch(`/api/v1/question-versions/${versionId}/figures`,{signal:controller.signal,cache:'no-store',credentials:'same-origin'})
   .then(async response=>{if(!response.ok)throw Error();const body=await response.json();const result=body.data?.items;if(!Array.isArray(result)||!result.length||result.some(item=>typeof item.url!=='string'||!/^https?:\/\//.test(item.url)))throw Error();if(!controller.signal.aborted)setItems(result);})
   .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
  return()=>controller.abort();
 },[versionId,retry,onReady]);
 return <div className="my-4 space-y-3" aria-label={uiText("原题图表")}>{failed?<div role="alert"><p>{uiText("题目图表加载失败。")}</p><button className="study-text-link min-h-11" onClick={()=>setRetry(n=>n+1)}>{uiText("重新加载")}</button></div>:!items?<p role="status" className="text-sm text-ink-soft">{uiText("正在读取题目图表…")}</p>:items.map((item,i)=><figure key={item.url}>
 {/* Signed source images already have bounded dimensions and five-minute URLs. */}
 {/* eslint-disable-next-line @next/next/no-img-element */}
 <img src={item.url} alt={uiText("原题图表 {v0}", {v0: String(i+1)})} referrerPolicy="no-referrer" className="h-auto max-h-[70vh] max-w-full object-contain" onLoad={()=>{loaded.current.add(i);if(loaded.current.size===items.length)onReady?.(true);}} data-original-figure={versionId} onError={()=>{setFailed(true);onReady?.(false);}}/>
 </figure>)}</div>;
}
