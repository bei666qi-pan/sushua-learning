'use client';
import {useUiText} from '@/i18n/text';

import React,{useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {classroomRequest} from './classroom-client';

export function ClassroomRecoveryButton({sessionId,learnerId,onRecovered}:{sessionId:string;learnerId:string;onRecovered?:()=>Promise<unknown>}){
 const uiText = useUiText();

 const lock=useRef(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function recover(){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');
  try{
   if(await ensureSiteAiConsent()!==learnerId)throw Error('账号已变化，请回到原账号整理。');
   await classroomRequest(sessionId+'/recover',{},learnerId);
   window.dispatchEvent(new Event('classroom-record-updated'));
   await onRecovered?.();
  }catch(cause){setError(cause instanceof Error?cause.message:'暂时无法整理，请重试。');}
  finally{lock.current=false;setBusy(false);}
 }
 return <div><Button disabled={busy} onClick={()=>void recover()}>{busy?uiText("正在准备…"):uiText("整理已保存内容")}</Button>{error&&<p role="alert" className="nb-error">{uiText.error(error)}</p>}</div>;
}
