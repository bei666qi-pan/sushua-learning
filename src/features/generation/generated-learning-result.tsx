'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
import {confirmGeneratedLearning,type GeneratedLearningKind} from './bulk-learning-confirmation';
import {GeneratedFlashcardsResult} from './generated-flashcards-result';
type Props={kind:GeneratedLearningKind;workspaceId:string;learnerId:string;jobId:string;versionIds:string[];onRegenerate?:()=>void;onStartReview?:()=>void;partial?:boolean};
export function GeneratedLearningResult(props:Props){
 return props.kind==='flashcards'?<GeneratedFlashcardsResult {...props}/>:<GeneratedQuestionResult {...props}/>;
}
function GeneratedQuestionResult(props:Props){
 const uiText = useUiText();

 const {versionIds,onRegenerate}=props;
 const unit='道题';
 const [busy,setBusy]=useState(false),[completed,setCompleted]=useState(0),[error,setError]=useState(''),[destination,setDestination]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 const reviewHref=(id:string)=>`/question-review/${id}?batch=${versionIds.join(',')}`;
 async function confirm(){
  if(active.current)return;
  const controller=new AbortController();active.current=controller;setBusy(true);setError('');setCompleted(0);
  try{
   const href=await confirmGeneratedLearning({...props,signal:controller.signal,onProgress:setCompleted});
   controller.signal.throwIfAborted();setDestination(href);
  }catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error&&/[\u4e00-\u9fff]/.test(cause.message)?cause.message:'暂未全部确认成功，请重试；已确认的内容会保留。');}
  finally{if(!controller.signal.aborted)setBusy(false);if(active.current===controller)active.current=null;}
 }
 return <div className="mt-4 rounded-xl border border-line bg-pine-soft p-4" aria-busy={busy}>
  <h5 className="font-semibold">{uiText("已生成")}{versionIds.length} {unit}</h5>
  <p className="mt-2 text-sm text-ink-soft">{uiText("可一键确认全部题目，确认后再点击“开始刷题”，也可逐题核对。AI 内容可能有误。")}</p>
  <div className="mt-4 flex flex-wrap items-center gap-3">
   {destination?<a className="inline-flex min-h-11 items-center justify-center rounded-lg bg-pine px-5 py-2 text-sm text-white" href={destination}>{uiText("开始刷题")}</a>:<button type="button" disabled={busy} onClick={()=>void confirm()} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-pine px-5 py-2 text-sm text-white disabled:opacity-50">{busy?uiText("正在确认 {v0}/{v1}…", {v0: String(completed),v1: String(versionIds.length)}):uiText("一键确认")}</button>}
   {!busy&&<a className="inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-card px-4 py-2 text-sm text-pine" href={reviewHref(versionIds[0])}>{uiText("逐题核对")}</a>}
   {onRegenerate&&<button type="button" disabled={busy} onClick={onRegenerate} className="inline-flex min-h-11 items-center px-3 py-2 text-sm text-pine disabled:opacity-50">{uiText("再生成一组")}</button>}
  </div>
  {busy&&<p role="status" className="mt-3 text-sm">{uiText("已确认")}{completed} / {versionIds.length}{uiText("，全部确认后可开始刷题。")}</p>}
  {error&&<p role="alert" className="mt-3 text-sm">{uiText.error(error)} {uiText("已完成")}{completed} / {versionIds.length}。</p>}
  {destination&&<p role="status" className="mt-3 text-sm">{uiText("全部题目已确认，点击“开始刷题”进入练习。")}</p>}
  {!busy&&<details className="mt-3"><summary className="min-h-11 cursor-pointer content-center text-sm text-pine">{uiText("查看全部")}{versionIds.length} {unit}</summary>
   <div className="flex flex-wrap gap-2">{versionIds.map((id,index)=><a key={id} className="inline-flex min-h-11 items-center rounded-lg border border-line bg-card px-3 text-sm text-pine" href={reviewHref(id)}>{uiText("核对第")}{index+1} {uiText("题")}</a>)}</div>
  </details>}
 </div>;
}
