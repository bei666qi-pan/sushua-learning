'use client';
import {useUiText} from '@/i18n/text';


import React,{useEffect,useRef,useState} from 'react';
import {confirmQuestion} from './question-confirmation-client';

type Props={questionId:string;questionVersionId:string;onConfirmed?:()=>void;alreadyLearnable?:boolean};
export function QuestionConfirmationPanel(props:Props) {
  return <ConfirmationForm key={`${props.questionId}:${props.questionVersionId}`} {...props}/>;
}
function ConfirmationForm({questionId,questionVersionId,onConfirmed,alreadyLearnable=false}:Props) {
 const uiText = useUiText();

  const [reviewed,setReviewed]=useState(false);
  const [state,setState]=useState<'idle'|'saving'|'done'|'failed'>('idle');
  const [message,setMessage]=useState('');
  const key=useRef<string|null>(null);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function submit() {
    if(!reviewed||pending.current||state==='done') return;
    key.current??=crypto.randomUUID();
    const controller=new AbortController();pending.current=controller;
    setState('saving');setMessage('');
    try {
      await confirmQuestion({questionId,questionVersionId,idempotencyKey:key.current,reviewed:true,signal:controller.signal});
      if(!controller.signal.aborted) {setState('done');onConfirmed?.();}
    }catch(error){
      if(controller.signal.aborted) return;
      setState('failed');
      const code=error instanceof Error?error.message:'';
      setMessage(code==='question_version_conflict'?'题目已被修改，请刷新后重新核对。':code==='question_review_required'?'题目或来源需要修正，请重新核对。':'尚未确认成功，请重试；重试不会重复记录。');
    }finally{if(pending.current===controller) pending.current=null;}
  }
  return <section className="question-confirmation rounded-2xl border border-pine/20 bg-paper p-5" aria-label={uiText("确认核对结果")}>
    <p className="text-sm text-ink-soft">{alreadyLearnable?uiText("核对无误后，可保存本题的核对记录。"):uiText("请先查看题干、答案及引用原文，再确认核对结果。")}</p>
    {state==='done'?<p role="status" className="mt-4 text-pine">{uiText("已确认，可以开始练习")}</p>:<>
      <label className="mt-4 flex min-h-11 items-center gap-3 text-ink">
        <input type="checkbox" checked={reviewed} disabled={state==='saving'} onChange={event=>setReviewed(event.target.checked)}/>
        {uiText("我已核对题干、答案和原文依据")}</label>
      <button type="button" disabled={!reviewed||state==='saving'} onClick={()=>void submit()} className="mt-4 min-h-11 rounded-xl bg-pine px-5 py-2 text-white disabled:opacity-50">
        {state==='saving'?uiText("正在保存…"):alreadyLearnable?uiText("保存核对结果"):uiText("确认后可练习")}
      </button>
      {state==='saving'?<p role="status" aria-busy="true" className="mt-3 text-sm">{uiText("正在保存…")}</p>:null}
      {message?<p role="alert" className="mt-3 text-sm text-ink">{message}</p>:null}
    </>}
  </section>;
}
