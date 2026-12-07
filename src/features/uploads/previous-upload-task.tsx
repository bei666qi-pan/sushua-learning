'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useState} from 'react';
import Link from 'next/link';
import {createUploadRecoveryStore,type UploadRecovery} from './recovery';
import {processingState,processingPercent,type ProcessingStatus} from './processing';
import {ProcessingProgress} from './processing-progress';

/** An explicit, read-only view. Never enters the upload/classification pipeline. */
export function PreviousUploadTask({workspaceId}:{workspaceId:string}){
 const uiText = useUiText();

 const [saved,setSaved]=useState<UploadRecovery|null>(null);
 const [attempt,setAttempt]=useState(0);
 const [status,setStatus]=useState<ProcessingStatus>();
 const [percent,setPercent]=useState(0);
 const [querying,setQuerying]=useState(false);
 const [error,setError]=useState('');
 useEffect(()=>{
  try{setSaved(createUploadRecoveryStore(sessionStorage).read(workspaceId));}
  catch{setError('无法读取上次任务记录，你仍可上传新文件。');}
 },[workspaceId]);
 useEffect(()=>{
  if(!attempt||!saved)return;
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  let jobId=saved.jobId;
  async function poll(){
   try{
    const response=await fetch(`/api/v1/jobs/${encodeURIComponent(jobId)}`,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),cache:'no-store'});
    if(controller.signal.aborted)return;
    if([401,403,404].includes(response.status)){
     setSaved(null);setStatus(undefined);setQuerying(false);
     try{createUploadRecoveryStore(sessionStorage).clear(workspaceId);setError('上次任务不存在或当前无权查看，你可以上传新文件。');}
     catch{setError('上次任务无法查看，本地记录清理失败；你仍可上传新文件。');}
     return;
    }
    if(!response.ok)throw new Error();
    const job=(await response.json()).data;
    if(controller.signal.aborted)return;
    if(!job||!['file.scan','document.parse'].includes(job.type)||!['queued','running','succeeded','partially_succeeded','failed','dead_lettered','cancelled','cancel_requested'].includes(job.state))throw new Error();
    const next=processingState(job);
    // Follow the scan handoff before presenting the actual parsing stage.
    if(next.nextJobId){jobId=next.nextJobId;timer=setTimeout(()=>void poll(),0);return;}
    setStatus(next.state==='ready'?{...next,message:'上次上传的资料已读取完成。'}:next);setPercent(processingPercent(job));setQuerying(false);
    if(next.state==='processing')timer=setTimeout(()=>void poll(),800);
   }catch{
    if(!controller.signal.aborted){setStatus(undefined);setQuerying(false);setError('暂时无法查询上次任务，请重试。');}
   }
  }
  void poll();return()=>{controller.abort();clearTimeout(timer);};
 },[attempt,saved,workspaceId]);
 function query(){setError('');setStatus(undefined);setPercent(0);setQuerying(true);setAttempt(value=>value+1);}
 if(!saved&&!error)return null;
 return <section className="upload-feedback" aria-label={uiText("上次上传任务")}>
  {saved&&!attempt&&<button type="button" className="study-text-link" onClick={query}>{uiText("查看上次任务")}</button>}
  {!!attempt&&saved&&<p>{uiText("上次上传")}</p>}
  {querying&&<p role="status">{uiText("正在查询上次任务状态…")}</p>}
  {error&&<p role="alert">{uiText.error(error)}</p>}
  {error&&saved&&<button type="button" className="study-text-link" onClick={query}>{uiText("重试查询")}</button>}
  {status&&(status.state==='failed'||status.state==='partial'?<p role="status">{status.message}</p>:<ProcessingProgress key={attempt} status={status} percent={percent}/>)}
  {saved&&(status?.state==='ready'||status?.state==='partial')&&<Link className="study-text-link" href={`/source-review/${encodeURIComponent(saved.documentVersionId)}`}>{uiText("查看原文")}</Link>}
 </section>;
}
