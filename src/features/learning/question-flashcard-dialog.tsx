'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
type Item={id:string;stem:string;converted:boolean};
export function QuestionFlashcardDialog({workspaceId,title,onClose}:{workspaceId:string;title:string;onClose:()=>void}){
 const uiText = useUiText();

 const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLElement|null>(null);
 const [loaded,setLoaded]=useState(false);
 const [items,setItems]=useState<Item[]>([]),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<{count:number;href:string}>();
 useEffect(()=>{opener.current=document.activeElement as HTMLElement;dialog.current?.showModal();const controller=new AbortController();
  fetch(`/api/v1/workspaces/${workspaceId}/question-flashcards`,{signal:controller.signal,cache:'no-store'}).then(async r=>{const v=await r.json();if(!r.ok)throw Error(v.error??'无法读取题目');if(controller.signal.aborted)return;setLoaded(true);setItems(v.data.items);setSelected(v.data.items.filter((i:Item)=>!i.converted).slice(0,100).map((i:Item)=>i.id));}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return()=>{controller.abort();opener.current?.focus();};
 },[workspaceId]);
 async function generate(){setBusy(true);setError('');try{const r=await fetch(`/api/v1/workspaces/${workspaceId}/question-flashcards`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({questionVersionIds:selected})});const v=await r.json();if(!r.ok)throw Error(v.error??'暂时无法生成闪卡');setResult(v.data);}catch(e){setError(e instanceof Error?e.message:'生成未完成');}finally{setBusy(false);}}
 return <dialog ref={dialog} className="question-card-dialog" aria-labelledby="question-card-title" onCancel={e=>{e.preventDefault();if(!busy)onClose();}}><header><div><h2 id="question-card-title">{uiText("生成闪卡")}</h2><p>{title}</p></div><button type="button" className="study-text-link" onClick={onClose} disabled={busy}>{uiText("关闭")}</button></header>
  {result?<div className="preparation-outcome"><h3>{uiText("已生成")}{result.count} {uiText("张闪卡")}</h3><p>{uiText("由已有题目与解析转换，保留原题及资料依据。")}</p><a className="study-button" href={result.href}>{uiText("开始闪卡复习")}</a></div>:<><p className="question-card-help">{uiText("把已有题目转成问答卡，答案保留解析与资料依据。默认选择尚未生成闪卡的题目。")}</p><div className="question-card-selection"><label><input type="checkbox" checked={items.length>0&&selected.length===items.filter(i=>!i.converted).slice(0,100).length} onChange={e=>setSelected(e.target.checked?items.filter(i=>!i.converted).slice(0,100).map(i=>i.id):[])}/>{uiText("选择未转换题目")}</label><span>{uiText("已选")}{selected.length} {uiText("题")}</span></div><ul className="question-card-questions">{items.map(i=><li key={i.id}><label><input type="checkbox" disabled={busy} checked={selected.includes(i.id)} onChange={e=>setSelected(s=>e.target.checked?s.length<100?[...s,i.id]:s:s.filter(id=>id!==i.id))}/><span>{i.stem}</span>{i.converted&&<small>{uiText("已生成")}</small>}</label></li>)}</ul>{!items.length&&!error&&<p role="status">{loaded?uiText("暂无可学习题目，请先完成资料整理。"):uiText("正在读取可学习题目…")}</p>}<footer><span>{uiText("每题最多一张，相同内容自动合并")}</span><button type="button" className="study-button" disabled={busy||!selected.length} onClick={()=>void generate()}>{busy?uiText("正在生成…"):uiText("生成闪卡")}</button></footer></>}
  {error&&<p role="alert" className="upload-inline-error">{uiText.error(error)}</p>}
 </dialog>;
}
