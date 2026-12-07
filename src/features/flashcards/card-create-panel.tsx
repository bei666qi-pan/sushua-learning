'use client';
import {useUiText} from '@/i18n/text';

import React,{useCallback,useEffect,useId,useRef,useState} from 'react';
import {readPendingCard,submitDurableCard} from './card-create-session';
import type {CardCreateRequest} from './card-create-client';
import {notifyReviewChanged} from './review-events';
type Pending=Omit<CardCreateRequest,'signal'>;
export function CardCreatePanel({workspaceId,deckId,learnerId,reviewsEnabled=false,onSaved}:{workspaceId:string;deckId:string;learnerId:string;reviewsEnabled?:boolean;onSaved?:()=>void}){
 const uiText = useUiText();

  const id=useId(),firstInput=useRef<HTMLTextAreaElement|null>(null),request=useRef<AbortController|null>(null);
  const [front,setFront]=useState(''),[back,setBack]=useState(''),[pending,setPending]=useState<Pending|null>(null);
  const [ready,setReady]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
  const restore=useCallback(()=>{
    try{const recovered=readPendingCard({workspaceId,deckId,learnerId},window.localStorage);setPending(recovered);setReady(true);}
    catch(cause){setReady(false);setError(message(cause));}
  },[workspaceId,deckId,learnerId]);
  useEffect(()=>{restore();return()=>{request.current?.abort();request.current=null;};},[restore]);
  useEffect(()=>{
    function changed(event:StorageEvent){
      if(request.current||event.storageArea!==window.localStorage)return;
      if(event.key===null||event.key===`sushua.card-pending.v1:${learnerId}:${workspaceId}:${deckId}`)restore();
    }
    window.addEventListener('storage',changed);return()=>window.removeEventListener('storage',changed);
  },[restore,workspaceId,deckId,learnerId]);
  async function save(){
    if(request.current||!ready)return;
    const controller=new AbortController();request.current=controller;setBusy(true);setSaved(false);setError('');
    try{
      const original=pending??{workspaceId,deckId,learnerId,front,back,clientKey:crypto.randomUUID()};
      await submitDurableCard({...original,signal:controller.signal},{storage:window.localStorage,locks:navigator.locks});
      controller.signal.throwIfAborted();setPending(null);setFront('');setBack('');setSaved(true);notifyReviewChanged(workspaceId);onSaved?.();
    }catch(cause){if(!controller.signal.aborted){
      setError(message(cause));restore();
      if(cause instanceof Error&&['learner_identity_changed','not_found'].includes(cause.message))setReady(false);
    }}finally{if(request.current===controller)request.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  useEffect(()=>{if(saved)firstInput.current?.focus();},[saved]);
  return <section aria-label={uiText("手动添加闪卡")} className="flashcard-create-panel mt-4 border border-line p-5">
    {error?<p role="alert" className="mt-3 text-sm text-ink">{uiText.error(error)}</p>:null}
    {saved?<div className="mt-3"><p role="status" className="text-pine">{uiText("已保存闪卡，可以继续添加或前往复习。")}</p>{reviewsEnabled?<a href={`/reviews/${workspaceId}?queue=new`} className="inline-flex min-h-11 items-center text-pine underline">{uiText("去复习新卡")}</a>:null}</div>:null}
    {!ready?<p role="status" className="mt-3 text-sm">{error?uiText("当前无法安全编辑，请从学习记录重新打开后再试。"):uiText("正在检查待确认卡片…")}</p>:pending?<section aria-label={uiText("待确认卡片")} className="mt-4 rounded-xl border border-line bg-paper p-4">
      <h4 className="font-medium">{uiText("有一张卡片尚待确认")}</h4>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm">{uiText("原问题：")}{pending.front}</p>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm">{uiText("原答案：")}{pending.back}</p>
      <p className="mt-3 text-sm text-ink-soft">{uiText("请先确认上次保存结果。")}</p>
      <button type="button" disabled={busy} onClick={()=>void save()} className="mt-3 min-h-11 rounded-xl bg-pine px-5 py-2 text-white disabled:opacity-50">{busy?uiText("正在确认…"):uiText("核对原卡片")}</button>
    </section>:<form onSubmit={event=>{event.preventDefault();void save();}} className="mt-4 space-y-4">
      <div><label htmlFor={`${id}-front`} className="block text-sm font-medium">{uiText("问题")}</label><textarea ref={firstInput} id={`${id}-front`} rows={3} required maxLength={20000} disabled={busy} value={front} onChange={event=>setFront(event.target.value)} className="mt-2 w-full resize-y rounded-xl border border-line bg-paper p-3 text-ink"/></div>
      <div><label htmlFor={`${id}-back`} className="block text-sm font-medium">{uiText("答案")}</label><textarea id={`${id}-back`} rows={4} required maxLength={20000} disabled={busy} value={back} onChange={event=>setBack(event.target.value)} className="mt-2 w-full resize-y rounded-xl border border-line bg-paper p-3 text-ink"/></div>
      <button type="submit" disabled={busy||!front.trim()||!back.trim()} className="min-h-11 rounded-xl bg-pine px-5 py-2 text-white disabled:opacity-50">{busy?uiText("正在保存…"):uiText("保存闪卡")}</button>
    </form>}
  </section>;
}
function message(cause:unknown){
  const code=cause instanceof Error?cause.message:'';
  if(code==='learner_identity_changed')return '学习身份已变化，请从学习记录重新打开。原卡片请求不会转交给新身份。';
  if(code==='not_found')return '卡组已删除或当前身份没有编辑权限。原请求仍保留，请勿换编号重复提交。';
  if(code==='card_request_busy')return '另一个页面正在保存此卡组的卡片，请等待完成后核对原卡片。';
  if(code==='card_lock_unavailable'||code.startsWith('card_pending_'))return '无法安全读取或保存待确认卡片，请检查浏览器存储权限。原文不会被自动覆盖。';
  if(code==='invalid_card_request')return '问题和答案不能为空，每面最多20000字，不能包含控制字符。';
  if(code==='idempotency_conflict')return '原请求内容不一致，请保留当前记录，不要重复创建。';
  return '暂时无法确认结果，请核对原卡片；原文与编号已保留时会按原请求重试。';
}
