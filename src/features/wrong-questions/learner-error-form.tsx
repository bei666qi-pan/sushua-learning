'use client';
import {useUiText} from '@/i18n/text';


import React, { useEffect, useId, useRef, useState } from 'react';
import { v7 as uuidv7 } from 'uuid';
import { saveLearnerError } from './learner-error-client';
import { createErrorDraftStore } from './learner-error-draft';

export function LearnerErrorForm({ workspaceId, responseId, learnerId }: { workspaceId: string; responseId: string; learnerId?: string }) {
 const uiText = useUiText();

  const fieldId=useId();
  const [errorType,setErrorType]=useState('概念不清');
  const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [saved,setSaved]=useState(false);
  const [ready,setReady]=useState(false);
  const [storageError,setStorageError]=useState(false);
  const store=useRef<ReturnType<typeof createErrorDraftStore> | null>(null);
  const pending=useRef<{id:string;errorType:string;note:string} | undefined>(undefined);
  const controller=useRef<AbortController | null>(null);
  useEffect(()=>{
    try {
      if(!learnerId) throw new Error('missing_learner');
      store.current=createErrorDraftStore(sessionStorage,{learnerId,workspaceId,responseId});
      const draft=store.current.read();
      if(draft) {setErrorType(draft.errorType);setNote(draft.note);pending.current=draft.pending;setFailed(Boolean(draft.pending));}
      setReady(true);
    } catch {setStorageError(true);}
    return ()=>{controller.current?.abort();store.current=null;};
  },[learnerId,workspaceId,responseId]);
  function edit(type:string,text:string) {
    setErrorType(type);setNote(text);
    try {if(!store.current) throw new Error('missing_store');store.current.write({version:1,errorType:type,note:text});setStorageError(false);}
    catch {setStorageError(true);}
  }
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    if(controller.current || !ready || storageError) return;
    const request=new AbortController(); controller.current=request;
    pending.current ??= {id:uuidv7(),errorType,note};
    setBusy(true); setFailed(false);
    try {
      if(!store.current) throw new Error('missing_store');
      store.current.write({version:1,errorType,note,pending:pending.current});
      await saveLearnerError({workspaceId,responseId,...pending.current,signal:AbortSignal.any([request.signal,AbortSignal.timeout(15_000)])});
      if(!request.signal.aborted) {store.current.clear();setSaved(true);pending.current=undefined;}
    } catch {if(!request.signal.aborted) setFailed(true);}
    finally {if(!request.signal.aborted) {setBusy(false);controller.current=null;}}
  }
  return <form onSubmit={submit} aria-busy={busy} className="mt-5 rounded-xl border border-line bg-card p-4">
    <h2 className="font-semibold">{uiText("自己记录错因")}</h2>
    <p className="mt-2 text-sm text-ink-soft">{uiText("写下自己的想法，离开前记得保存。")}</p>
    {storageError && <p role="alert">{uiText("浏览器无法保存或恢复草稿，请先复制输入内容；暂不能提交。")}</p>}
    <label htmlFor={`${fieldId}-type`} className="mt-3 block text-sm">{uiText("主要原因")}</label>
    <select id={`${fieldId}-type`} value={errorType} disabled={!ready || busy || failed || saved} onChange={event=>edit(event.target.value,note)} className="mt-2 min-h-11 w-full rounded-lg border border-line bg-card px-3">
      {['概念不清','审题遗漏','计算失误','记忆不牢','其他原因'].map(value=><option key={value} value={value}>{uiText(value)}</option>)}
    </select>
    <label htmlFor={`${fieldId}-note`} className="mt-3 block text-sm">{uiText("补充说明（选填）")}</label>
    <textarea id={`${fieldId}-note`} value={note} maxLength={2000} disabled={!ready || busy || failed || saved} onChange={event=>edit(errorType,event.target.value)} className="mt-2 min-h-24 w-full rounded-lg border border-line bg-card p-3" />
    {failed && <p role="alert" className="mt-3 text-sm">{uiText("尚未确认保存，输入已保留在本页。请重试原记录，不要刷新或关闭页面。")}</p>}
    {saved ? <p role="status" className="mt-3 text-pine">{uiText("错因已保存")}</p> : <button disabled={!ready || busy || storageError} type="submit" className="mt-3 min-h-11 rounded-lg bg-pine px-4 text-white disabled:opacity-50">{busy?uiText("正在保存…"):failed?uiText("重试保存错因"):uiText("保存错因")}</button>}
  </form>;
}
