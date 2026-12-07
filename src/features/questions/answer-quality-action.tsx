'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useState} from 'react';
import {answerQualityMessage,readAnswerQuality,requestAnswerQuality,type AnswerQualityView} from './answer-quality-client';

const ACTIVE=new Set(['queued','running','cancel_requested']);
export function AnswerQualityAction({workspaceId,documentVersionId,returnTo,questionVersionIds}:{workspaceId:string;documentVersionId:string;returnTo?:string;questionVersionIds?:string[]}){
 const uiText = useUiText();

 const [view,setView]=useState<AnswerQualityView|null|undefined>(undefined),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{const controller=new AbortController();
  void readAnswerQuality(workspaceId,documentVersionId,controller.signal).then(next=>{if(!controller.signal.aborted){setView(next);setError('');}}).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error&&/[\u4e00-\u9fff]/.test(cause.message)?cause.message:'暂时无法读取复核状态');});
  return()=>controller.abort();
 },[workspaceId,documentVersionId]);
 useEffect(()=>{if(!view||!ACTIVE.has(view.state))return;const controller=new AbortController();const timer=setTimeout(()=>{void readAnswerQuality(workspaceId,documentVersionId,controller.signal).then(next=>{if(!controller.signal.aborted)setView(next);}).catch(()=>{});},2000);return()=>{controller.abort();clearTimeout(timer);};},[workspaceId,documentVersionId,view]);
 async function start(){if(busy)return;setBusy(true);setError('');try{setView(await requestAnswerQuality(workspaceId,documentVersionId,undefined,questionVersionIds));}catch(cause){setError(cause instanceof Error&&/[\u4e00-\u9fff]/.test(cause.message)?cause.message:'暂时无法启动答案复核，请检查网络后重试。');}finally{setBusy(false);}}
 const working=busy||(view!=null&&ACTIVE.has(view.state));
 const done=view&&['succeeded','partially_succeeded'].includes(view.state)&&view.agreed!==undefined;
 const disagreed=view?.disagreedVersionIds?.[0];
 const href=disagreed?`/question-management/${workspaceId}?document=${documentVersionId}&selected=${disagreed}${returnTo?`&returnTo=${encodeURIComponent(returnTo)}`:''}`:undefined;
 return <div className="answer-quality-action">
  <button type="button" className="study-text-link min-h-11" disabled={working} onClick={()=>void start()}>{working?uiText("正在复核答案…"):questionVersionIds?uiText("AI 复核所选 {v0} 题", {v0: String(questionVersionIds.length)}):uiText("AI 复核全部答案")}</button>
  {done?<p role="status">{answerQualityMessage(view)}{href?<a className="study-text-link" href={href}>{uiText("查看可能有误的题目")}</a>:null}</p>:null}
  {view?.state==='failed'?<p role="status">{uiText("上次复核未完成，可再试一次。")}</p>:null}
  {error?<p className="upload-inline-error" role="alert">{uiText.error(error)}</p>:null}
 </div>;
}
