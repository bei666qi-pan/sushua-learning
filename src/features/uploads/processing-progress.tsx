'use client';
import {useUiText} from '@/i18n/text';

import {AiDegradedState,aiFallbackKind} from '@/components/study/ai-degraded-state';
import React,{useEffect,useState} from 'react';
import type {ProcessingStatus} from './processing';
import {AiActivity} from '@/components/ui/ai-activity';
import {QueueNotice} from '@/components/study/queue-notice';

export function ProcessingProgress({status}:{status?:ProcessingStatus;percent:number}){
 const uiText = useUiText();

 const state=status?.state??'processing';
 const running=state==='processing';
 const [elapsed,setElapsed]=useState(0);
 useEffect(()=>{
  if(!running)return;
  const started=Date.now();
  const timer=setInterval(()=>setElapsed(Math.floor((Date.now()-started)/1000)),1000);
  return()=>clearInterval(timer);
 },[running]);
 const duration=elapsed<60?uiText('已等待 {v0} 秒',{v0:elapsed}):uiText('已等待 {v0} 分 {v1} 秒',{v0:Math.floor(elapsed/60),v1:elapsed%60});
 const label=status?.firstUsefulPages?uiText('已读出前 {v0} 页，其余页面继续解析…',{v0:status.firstUsefulPages}):status?.message??uiText('文件已上传，等待处理。');

 if(state==='failed')return <AiDegradedState code={status?.errorCode} detail={aiFallbackKind(status?.errorCode)==='unavailable'?status?.message:undefined}/>;
 if(status?.waiting&&status.message.includes('排队'))return <QueueNotice/>;
 return <AiActivity label={label} state={state==='ready'?'complete':status?.waiting?'queued':'running'} facts={running?<span aria-hidden="true">{duration}</span>:undefined}/>;
}
