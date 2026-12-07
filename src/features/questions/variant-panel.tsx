'use client';
import {useUiText} from '@/i18n/text';

import {AiActivity} from '@/components/ui/ai-activity';
import {createSubmissions} from '../generation/submissions';
import React,{useEffect,useRef,useState} from 'react';
import {submitVariant,readVariantJob,cancelVariantJob,isVariantParameterRejection,type VariantTarget,type VariantJobView} from './variant-client';
import type {VariantStyle} from './variant-request';
import {createVariantPendingStore} from './variant-pending-store';
import {withVariantRequestLock} from './variant-request-lock';

type Props={learnerId:string;workspaceId:string;questionId:string;parentVersionId:string};
const submissions=createSubmissions<{difficultyDelta:-1|0|1;style:VariantStyle},VariantTarget>();
const labels:Record<VariantJobView['state'],string>={queued:'正在准备',running:'正在生成，请稍候。',
  cancel_requested:'已请求取消，正在等待后台确认。',cancelled:'任务已取消。',failed:'生成或校验未通过，没有可供练习的新题目。',
  dead_lettered:'任务多次处理失败，已停止。',partially_succeeded:'任务仅部分完成，暂不能用于练习。',succeeded:'变式题已生成，请先核对题干、答案和原文。'};
const terminal=(state:VariantJobView['state'])=>['succeeded','failed','dead_lettered','cancelled','partially_succeeded'].includes(state);

export function VariantPanel(props:Props){return <VariantForm key={`${props.learnerId}:${props.workspaceId}:${props.parentVersionId}`} {...props}/>;}
function VariantForm({learnerId,workspaceId,questionId,parentVersionId}:Props){
 const uiText = useUiText();

  const [difficultyDelta,setDifficulty]=useState<-1|0|1>(0);
  const [style,setStyle]=useState<VariantStyle>('new_context');
  const [target,setTarget]=useState<VariantTarget|null>(null);
  const [job,setJob]=useState<VariantJobView|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [submitted,setSubmitted]=useState(false);
  const [canRevise,setCanRevise]=useState(false);
  const [storageReady,setStorageReady]=useState(false);
  const [identityChanged,setIdentityChanged]=useState(false);
  const key=useRef<string|null>(null),cancelKey=useRef<string|null>(null);
  const pending=useRef<AbortController|null>(null),mounted=useRef(false);
  const jobState=job?.state;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    const id=new URL(window.location.href).searchParams.get('variant_job');
    if(id){setSubmitted(true);setTarget({jobId:id,workspaceId,parentVersionId});}
    try{
      const saved=createVariantPendingStore(window.localStorage).read({learnerId,workspaceId,questionId,parentVersionId});
      if(saved){key.current=saved.idempotencyKey;setDifficulty(saved.difficultyDelta);setStyle(saved.style);setSubmitted(true);if(saved.jobId)setTarget({jobId:saved.jobId,workspaceId,parentVersionId});}
      const running=submissions.get(`${learnerId}:${workspaceId}:${parentVersionId}`);
      if(running){
        setBusy(true);setSubmitted(true);setDifficulty(running.intent.difficultyDelta);setStyle(running.intent.style);
        void running.promise.then(next=>{if(mounted.current){setTarget(next);setBusy(false);}},()=>{if(mounted.current){setBusy(false);setError('暂未确认生成结果，请重试原请求。');}});
      }
      setStorageReady(true);
    }catch{setError('无法可靠读取本地请求记录，请允许站点存储后刷新；暂不提交新任务。');}
  },[learnerId,workspaceId,questionId,parentVersionId]);
  useEffect(()=>{
    if(!target||busy||jobState&&terminal(jobState)) return;
    const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    async function poll(){
      try{
        const next=await readVariantJob({...target!,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
        if(controller.signal.aborted) return;
        setJob(next);setError('');
        if(!terminal(next.state)) timer=setTimeout(()=>void poll(),1500);
      }catch{if(mounted.current&&!controller.signal.aborted) setError('暂时无法读取任务状态；任务可能仍在处理，请重试读取。');}
    }
    void poll();return ()=>{controller.abort();clearTimeout(timer);};
  },[target,busy,revision,jobState]);
  async function submit(){
    if(!storageReady||identityChanged||pending.current||target) return;
    key.current??=crypto.randomUUID();
    const revising=canRevise;setCanRevise(false);
    const controller=new AbortController();pending.current=controller;setBusy(true);setSubmitted(true);setError('');
    try{
      const next=await submissions.start(`${learnerId}:${workspaceId}:${parentVersionId}`,{difficultyDelta,style},signal=>withVariantRequestLock({locks:navigator.locks,scope:{learnerId,workspaceId,questionId,parentVersionId},signal,action:async()=>{
        const store=createVariantPendingStore(window.localStorage);
        const saved=revising
          ?store.revise({learnerId,workspaceId,questionId,parentVersionId},{difficultyDelta,style},key.current!)
          :store.prepare({learnerId,workspaceId,questionId,parentVersionId},{difficultyDelta,style},key.current!);
        key.current=saved.idempotencyKey;
        const accepted=await submitVariant({learnerId,workspaceId,questionId,parentVersionId,difficultyDelta,style,idempotencyKey:saved.idempotencyKey,signal});
        store.accept({learnerId,workspaceId,questionId,parentVersionId},saved.idempotencyKey,accepted.jobId);
        return accepted;
      }})).promise;
      if(!mounted.current) return;
      setTarget(next);
      const url=new URL(window.location.href);url.searchParams.set('variant_job',next.jobId);window.history.replaceState(null,'',url);
    }catch(caught){if(mounted.current&&!controller.signal.aborted){
      const code=caught instanceof Error?caught.message:'';
      if(isVariantParameterRejection(caught)){setCanRevise(true);}
      if(code==='learner_identity_changed'){setIdentityChanged(true);}
      setError(code==='variant_request_busy'?'另一标签页正在提交本题，请稍后重试。':code==='variant_lock_unavailable'?'当前浏览器不支持安全的多页提交，请使用更新版本的浏览器。':code==='learner_identity_changed'?'学习身份已变化，请重新读取页面。':code.startsWith('variant_pending_')?'无法可靠保存或恢复原请求，尚未提交。请检查浏览器存储后刷新。':code==='variant_difficulty_unavailable'?'当前题目的难度不支持这次调整。':
        code==='variant_parent_concepts_required'?'父题尚未关联概念，暂不能生成变式题。':
        code==='variant_parent_sources_required'?'父题缺少有效来源，请先修正原文依据。':
        code==='variant_source_budget_exceeded'?'需要发送的依据超出本次处理范围，已停止提交。':
        '暂未确认生成结果，请重试。');
    }}finally{if(pending.current===controller){pending.current=null;if(mounted.current&&!controller.signal.aborted)setBusy(false);}}
  }
  async function cancel(){
    if(!target||pending.current||job&&terminal(job.state))return;
    const controller=new AbortController();pending.current=controller;cancelKey.current??=crypto.randomUUID();setBusy(true);setError('');
    try{
      const next=await cancelVariantJob({...target,idempotencyKey:cancelKey.current,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
      if(mounted.current&&!controller.signal.aborted)setJob(next);
    }catch{if(mounted.current&&!controller.signal.aborted)setError('取消尚未确认；将继续读取真实状态，不代表任务已停止。');}
    finally{if(pending.current===controller){pending.current=null;if(mounted.current&&!controller.signal.aborted)setBusy(false);}}
  }
  async function restart(){
    if(!job||!terminal(job.state)||pending.current)return;
    const controller=new AbortController();pending.current=controller;setBusy(true);
    try{
      await withVariantRequestLock({locks:navigator.locks,scope:{learnerId,workspaceId,questionId,parentVersionId},signal:controller.signal,action:async()=>{
        if(key.current)createVariantPendingStore(window.localStorage).clear({learnerId,workspaceId,questionId,parentVersionId},key.current);
      }});
      if(!mounted.current||controller.signal.aborted)return;
      const url=new URL(window.location.href);url.searchParams.delete('variant_job');window.history.replaceState(null,'',url);
      key.current=null;cancelKey.current=null;setTarget(null);setJob(null);setSubmitted(false);setCanRevise(false);setError('');
    }catch{if(mounted.current&&!controller.signal.aborted)setError('另一页面可能正在处理请求，或本地记录无法更新；暂不新建任务，请稍后重试。');}
    finally{if(pending.current===controller){pending.current=null;if(mounted.current&&!controller.signal.aborted)setBusy(false);}}
  }
  return <section id="variant" aria-label={uiText("生成变式题")} className="mt-6 rounded-2xl border border-line bg-card p-5">
    <h3 className="text-lg font-semibold">{uiText("再来一道变式题")}</h3>
    <p className="mt-2 text-sm text-ink-soft">{uiText("围绕同一知识点，再练一道。")}</p>
    {!target?<>
      <fieldset disabled={busy||identityChanged||(submitted&&!canRevise)||!storageReady} className="mt-4 space-y-3">
        <label className="block">{uiText("难度")}<select className="ml-3 min-h-11 rounded-lg border border-line bg-paper px-3" value={difficultyDelta} onChange={event=>setDifficulty(Number(event.target.value) as -1|0|1)}>
          <option value={0}>{uiText("同难度")}</option><option value={-1}>{uiText("降低难度")}</option><option value={1}>{uiText("提高难度")}</option>
        </select></label>
        <label className="block">{uiText("变化方式")}<select className="ml-3 min-h-11 rounded-lg border border-line bg-paper px-3" value={style} onChange={event=>setStyle(event.target.value as VariantStyle)}>
          <option value="new_context">{uiText("换个情境")}</option><option value="same_style">{uiText("保持题目风格")}</option>
        </select></label>
      </fieldset>
      <button type="button" disabled={busy||!storageReady||identityChanged} onClick={()=>void submit()} className="mt-4 min-h-11 rounded-xl bg-pine px-5 text-white disabled:opacity-50">{busy?uiText("正在提交…"):canRevise?uiText("修改参数后重试"):submitted?uiText("重试原请求"):uiText("生成变式题")}</button>
    </>:<>
      <AiActivity className="mt-4" label={job?labels[job.state]:uiText("正在读取任务状态…")} state={!job?'reconnecting':job.state==='queued'?'queued':job.state==='running'||job.state==='cancel_requested'?'running':job.state==='succeeded'?'complete':'failed'}/>
      {job?.reviewVersionId?<a className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-pine px-5 text-white" href={`/question-review/${job.reviewVersionId}`}>{uiText("核对新题目")}</a>:null}
      {job&&terminal(job.state)?<button type="button" disabled={busy} onClick={()=>void restart()} className="ml-3 mt-4 min-h-11 text-pine underline disabled:opacity-50">{uiText("再生成一道")}</button>:null}
      {(!job||!terminal(job.state))&&job?.state!=='cancel_requested'?<button type="button" disabled={busy} onClick={()=>void cancel()} className="mt-4 min-h-11 rounded-xl border border-line px-5 disabled:opacity-50">{busy?uiText("正在请求取消…"):uiText("取消任务")}</button>:null}
    </>}
    {busy&&!target?<AiActivity className="mt-3" label={uiText("正在提交…")}/>:null}
    {error?<div role="alert" className="mt-4 text-sm"><p>{uiText.error(error)}</p>{identityChanged?<button type="button" className="min-h-11 text-pine underline" onClick={()=>window.location.reload()}>{uiText("重新读取页面")}</button>:target?<button type="button" disabled={busy} className="min-h-11 text-pine underline" onClick={()=>setRevision(value=>value+1)}>{uiText("重试读取状态")}</button>:null}</div>:null}
  </section>;
}
