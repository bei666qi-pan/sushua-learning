'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';
import {brandName} from '@/i18n/brand';

import React,{useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {SectionHeading,CourseError,CourseLoading} from '@/features/courses/common';
import {dataRequest,type DataOverview} from './client';
import type {DataOperation} from './model';

const labels={notes:'笔记导出',records:'学习记录导出',delete:'删除学习数据'};
const states={queued:'等待处理',running:'正在处理',complete:'已完成',failed:'未完成',expired:'文件已过期'};

export function useDataOperations(pollId?:string|'all'){
 const {locale}=useUiText();
 const [overview,setOverview]=useState<DataOverview>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{const data=await dataRequest<DataOverview>();setOverview(data);return data;},[]);
 const active=overview?.items.some(o=>(pollId==='all'||o.id===pollId)&&(o.state==='queued'||o.state==='running'))??false;
 useEffect(()=>{if(!active)return;let stopped=false,timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{if(document.visibilityState==='visible')await load();}catch(e){if(!stopped)setError((e as Error).message);}finally{if(!stopped)timer=setTimeout(poll,2500);}};timer=setTimeout(poll,2500);return()=>{stopped=true;clearTimeout(timer);};},[active,load]);
 async function retry(id:string){setBusy(true);setError('');try{await dataRequest('/'+id+'/retry',{});await load();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function download(id:string){setBusy(true);setError('');try{const response=await fetch(`/api/v1/data-operations/${id}/download`,{cache:'no-store'});if(!response.ok){const body=await response.json();throw Error(body.error?.message??'下载未完成，请重试。');}const href=URL.createObjectURL(await response.blob());const a=document.createElement('a');a.href=href;a.download=`${brandName(locale)}-${id}.zip`;a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return {overview,error,setError,busy,load,retry,download};
}

export function DataOperationRows({operations,busy,onRetry,onDownload}:{operations:DataOperation[];busy:boolean;onRetry:(id:string)=>void;onDownload:(id:string)=>void}){
 const uiText = useUiText();

 return <ul className="v2-data-operation-list">{operations.map(op=>{
  const expired=op.kind!=='delete'&&(op.state==='expired'||Boolean(op.expiresAt&&new Date(op.expiresAt).getTime()<=Date.now()));
  return <li key={op.id}><div className="v2-data-operation-content">
   <div className="v2-data-operation-title"><h3>{uiText(labels[op.kind])}</h3><Badge variant="secondary">{expired?uiText("文件已过期"):uiText(states[op.state])}</Badge></div>
   <p>{new Date(op.createdAt).toLocaleString(uiText.locale)} · {op.scope==='all'?uiText("全部学习数据"):uiText("{v0} 门课程", {v0: String(op.courseIds.length)})}</p>
   {op.error&&<p role="alert">{uiText.error(op.error)}</p>}
   {op.kind==='delete'&&(op.state==='queued'||op.state==='running')&&<p>{uiText("课程已停止访问，正在清理关联数据与文件。")}</p>}
   <details className="v2-data-disclosure"><summary>{uiText("查看详情")}</summary><p>{uiText("操作编号：")}{op.id}</p></details>
  </div>{(op.state==='complete'&&op.kind!=='delete'&&!expired||op.state==='failed')&&<div className="v2-actions">
   {op.state==='complete'&&<Button variant="outline" disabled={busy} onClick={()=>onDownload(op.id)}>{uiText("下载 ZIP")}</Button>}
   {op.state==='failed'&&<Button variant="outline" disabled={busy} onClick={()=>onRetry(op.id)}>{uiText("重试")}</Button>}
  </div>}</li>;
 })}</ul>;
}

export function DataOperationsPanel(){
 const uiText = useUiText();

 const {overview,error,setError,busy,load,retry,download}=useDataOperations('all');
 useEffect(()=>{let live=true;void load().catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[load,setError]);
 return <main className="v2-page v2-data-page"><SectionHeading title={uiText("处理记录")} action={<Button variant="ghost" asChild><Link href="/account">{uiText("返回账号")}</Link></Button>}/><CourseError message={uiText.error(error)}/>
  {!overview&&error&&<Button variant="outline" onClick={()=>{setError('');void load().catch(e=>setError(e.message));}}>{uiText("重新加载")}</Button>}
  {!overview&&!error?<CourseLoading/>:overview&&<section id="operations" className="v2-data-history" aria-label={uiText("处理记录")}><div className="v2-data-history-heading"><div/><div className="v2-actions"><Button variant="ghost" disabled={busy} onClick={()=>void load().catch(e=>setError(e.message))}>{uiText("刷新")}</Button><Button variant="ghost" asChild><Link href="/feedback?category=data">{uiText("问题反馈")}</Link></Button></div></div>
   {!overview?.items.length?<p className="v2-data-empty">{uiText("暂无处理记录")}</p>:<DataOperationRows operations={overview.items} busy={busy} onRetry={retry} onDownload={download}/>}
  </section>}
 </main>;
}
