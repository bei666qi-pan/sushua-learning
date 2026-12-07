'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState,useId} from 'react';
import Link from 'next/link';
import {copyShareLink} from '@/components/study/share-link';
export function WorkspacePublicationPanel({workspaceId,title,onClose}:{workspaceId:string;title:string;onClose:()=>void}){
 const uiText = useUiText();

 const dialog=useRef<HTMLDialogElement>(null),heading=useId();
 const [publication,setPublication]=useState<{slug:string;questionCount:number;visibility?:'public'|'unlisted'}|null>(null);
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[loadFailed,setLoadFailed]=useState(false),[reload,setReload]=useState(0);
 const endpoint=`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/publication`;
 useEffect(()=>{if(!dialog.current?.open)dialog.current?.showModal();const controller=new AbortController();setLoading(true);setLoadFailed(false);setError('');
  fetch(endpoint,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])}).then(async response=>{const body=await response.json();if(!response.ok)throw Error(body.error?.message??'无法读取分享状态');if(!controller.signal.aborted){setPublication(body.data.slug?body.data:null);setLoading(false);}}).catch(e=>{if(!controller.signal.aborted){setError(e instanceof Error?e.message:'无法读取分享状态');setLoading(false);setLoadFailed(true);}});
  return()=>controller.abort();
 },[endpoint,reload]);
 async function change(method:'POST'|'DELETE',visibility:'public'|'unlisted'='unlisted'){
  if(busy)return;setBusy(true);setError('');setNotice('');
  try{const response=await fetch(endpoint,{method,credentials:'same-origin',headers:{'content-type':'application/json'},...(method==='POST'?{body:JSON.stringify({visibility})}:{}),signal:AbortSignal.timeout(60000)});const body=await response.json();if(!response.ok)throw Error(body.error?.message??'操作失败，请稍后重试');
   setPublication(body.data.slug?body.data:null);setNotice(method==='POST'?'分享设置已保存。':'分享已关闭，题目仍保留在你的资料中。');
  }catch(e){setError(e instanceof Error?e.message:'操作失败，请稍后重试');}finally{setBusy(false);}
 }
 async function copy(){if(!publication)return;const url=new URL(`/b/${publication.slug}`,window.location.origin).href;const copied=await copyShareLink(url,navigator.clipboard);setNotice(copied?'分享链接已复制。':'无法自动复制，请选中链接手动复制。');}
 const isPublic=publication?.visibility==='public';
 return <dialog ref={dialog} className="publication-dialog" aria-labelledby={heading} onClose={onClose} onCancel={event=>{if(busy)event.preventDefault();}}>
  <header className="publication-heading"><div><h2 id={heading}>{uiText("分享题库")}</h2><p className="publication-title">{title}</p></div><button className="publication-close" aria-label={uiText("关闭分享设置")} disabled={busy} onClick={()=>dialog.current?.close()}><span aria-hidden="true">×</span></button></header>
  {loading?<p role="status">{uiText("正在读取分享状态…")}</p>:!loadFailed?<>
   <section className="publication-scope" aria-label={uiText("当前分享范围")}><span className={`publication-badge ${isPublic?'is-public':''}`}>{publication?(isPublic?uiText("广场公开"):uiText("仅链接可见")):uiText("仅自己可见")}</span><p>{publication?(isPublic?uiText("所有人都能在题库广场找到并练习。"):uiText("拿到链接的人可以练习，不会出现在题库广场。")):uiText("创建链接后，就能邀请别人一起刷题。")}</p></section>
   {publication?<>
    <section className="publication-link"><label htmlFor={`${heading}-link`}>{uiText("分享链接")}</label><div className="publication-link-row"><input id={`${heading}-link`} className="study-input" readOnly value={typeof window==='undefined'?`/b/${publication.slug}`:new URL(`/b/${publication.slug}`,window.location.origin).href} onFocus={event=>event.target.select()}/><button className="study-button" disabled={busy} onClick={()=>void copy()}>{uiText("复制分享链接")}</button></div></section>
    <section className="publication-snapshot" aria-label={uiText("已分享题目")}><div><strong>{uiText("已分享")}{publication.questionCount} {uiText("道题")}</strong><p>{uiText("新增或修改题目后，更新到分享链接。")}</p><Link href={`/b/${publication.slug}`} className="study-text-link">{uiText("预览题库 ↗")}</Link></div><button className="study-outline-button" disabled={busy} onClick={()=>void change('POST',publication.visibility??'unlisted')}>{busy?uiText("正在更新…"):uiText("更新分享题目")}</button></section>
    <details className="publication-manage"><summary>{uiText("管理分享范围")}</summary><div><button className="study-outline-button" disabled={busy} onClick={()=>void change('POST',isPublic?'unlisted':'public')}>{isPublic?uiText("取消公开，仅保留链接"):uiText("公开到题库广场")}</button><button className="publication-stop" disabled={busy} onClick={()=>void change('DELETE')}>{uiText("关闭分享链接")}</button><p>{uiText("关闭后，原链接将无法访问。")}</p></div></details>
   </>:<div className="publication-create"><button className="study-button" disabled={busy} onClick={()=>void change('POST','unlisted')}>{busy?uiText("正在创建…"):uiText("生成分享链接")}</button><button className="study-text-link" disabled={busy} onClick={()=>void change('POST','public')}>{uiText("公开到题库广场")}</button></div>}
  </>:<button className="study-outline-button" onClick={()=>setReload(n=>n+1)}>{uiText("重新读取分享状态")}</button>}
  {error&&<p role="alert" className="publication-error">{uiText.error(error)}</p>}{notice&&<p role="status" className="publication-notice">{notice}</p>}
  <footer className="publication-privacy">{uiText("只分享题目，原始文件和学习记录不会公开。")}<br/>{uiText("公开到题库广场后，题库简介可能出现在搜索和 AI 回答中。")}</footer>
 </dialog>;
}
