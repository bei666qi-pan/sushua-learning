'use client';
import {useUiText} from '@/i18n/text';

import {sameReviewScope,type ReviewScope} from '../courses/review-scope';
import {saveCheckpoint} from '@/features/continuity/client';
import {NextLearningStep} from '@/features/continuity/next-step';
import Link from 'next/link';
import {ArrowLeft} from 'lucide-react';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {readReviewQueue,type ReviewQueue,type ReviewSubmission} from './review-client';
import {createReviewPendingStore} from './review-pending-store';
import {submitDurableReview,reconcileDurableReview} from './review-session';
import {ReviewCard} from './review-card';
import {StudyBackLink} from '@/components/study/app-shell';
import {useRememberStudy,useStudyLibrary} from '../workspace/use-study-library';
import {notifyReviewChanged} from './review-events';
import type {ReviewRating} from './fsrs-adapter';

type Pending=Omit<ReviewSubmission,'signal'>;
export function ReviewPanel({workspaceId,expectedLearnerId,initialQueue='due',deckId,courseReview=false,flashcardId,onSaved,onExit,embedded=false,inPlace=false,scope,queueOptions,queueTotals}:{workspaceId:string;expectedLearnerId?:string;initialQueue?:'due'|'new';deckId?:string;courseReview?:boolean;flashcardId?:string;onSaved?:()=>void;onExit?:()=>void;embedded?:boolean;inPlace?:boolean;scope?:ReviewScope;queueOptions?:Array<'due'|'new'>;queueTotals?:{due:number;new:number}}){
 const uiText = useUiText();

  const {items}=useStudyLibrary(true);
  const [queue,setQueue]=useState<'due'|'new'>(initialQueue);
  const availableQueues=useRef<Array<'due'|'new'>>(queueOptions??['due','new']).current,totals=useRef(queueTotals).current,reviewedByQueue=useRef({due:0,new:0});
  const [result,setResult]=useState<ReviewQueue|null>(null);
  useRememberStudy(result?{kind:'reviews',id:workspaceId,title:items.find(item=>item.id===workspaceId)?.title??'闪卡复习'}:null,result?.learnerId);
  const [pending,setPending]=useState<Pending|null>(null),[foreignPending,setForeignPending]=useState<Pending|null>(null);
  const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[revealed,setRevealed]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  const [canReconcile,setCanReconcile]=useState(false);
  const [reviewedCount,setReviewedCount]=useState(0);const counted=useRef(new Set<string>());
  const request=useRef<AbortController|null>(null),learner=useRef<string|undefined>(expectedLearnerId);
  const load=useCallback(async(mode:'due'|'new')=>{
    if(request.current)return;
    const controller=new AbortController();request.current=controller;
    setLoading(true);setError('');setCanReconcile(false);setRevealed(false);setResult(null);setQueue(mode);
    try{
      const next=await readReviewQueue({workspaceId,scope,flashcardId,learnerId:learner.current,queue:mode,limit:1,...(deckId?{deckId}:{}),signal:controller.signal});
      controller.signal.throwIfAborted();learner.current=next.learnerId;
      const recovered=(next.workspaceIds??[workspaceId]).map(id=>createReviewPendingStore(window.localStorage).read({workspaceId:id,learnerId:next.learnerId})).find(Boolean)??null;
      const matches=!recovered||!scope||sameReviewScope(recovered.reviewScope,scope)||!recovered.reviewScope&&next.items[0]?.flashcardId===recovered.flashcardId;
      setPending(matches?recovered:null);setForeignPending(matches?null:recovered);setResult(next);if(!flashcardId&&!scope)void saveCheckpoint(next.learnerId,{kind:'review',workspaceId,queue:mode,...(deckId?{deckId}:{})},{},next.items.length?'active':'complete').catch(()=>{});setRevealed(!!recovered&&next.items[0]?.flashcardVersionId===recovered.flashcardVersionId);
    }catch(cause){if(!controller.signal.aborted)setError(message(cause));}
    finally{if(request.current===controller)request.current=null;if(!controller.signal.aborted)setLoading(false);}
  },[workspaceId,deckId,flashcardId,scope]);
  useEffect(()=>{void load(initialQueue);return()=>{request.current?.abort();request.current=null;};},[load,initialQueue]);
  async function save(input:Pending,reconcile=false){
    if(request.current)return;
    const controller=new AbortController();request.current=controller;setSaving(true);setError('');setNotice('');
    let confirmed=false;
    try{
      const ports={storage:window.localStorage,locks:navigator.locks};
      const outcome=reconcile?await reconcileDurableReview({...input,signal:controller.signal},ports):
        {status:'saved' as const,receipt:await submitDurableReview({...input,signal:controller.signal},ports)};
      controller.signal.throwIfAborted();
      if(outcome.status==='saved'&&!counted.current.has(outcome.receipt.logId)){counted.current.add(outcome.receipt.logId);reviewedByQueue.current[queue]++;setReviewedCount(value=>value+1);}
      setPending(null);setRevealed(false);setResult(null);confirmed=true;if(outcome.status==='saved'){onSaved?.();notifyReviewChanged(input.workspaceId);if(scope&&scope.courseId!==input.workspaceId)notifyReviewChanged(scope.courseId);}
      setCanReconcile(false);
      setNotice(outcome.status==='saved'?'':
        '卡片已更新，请重新核对后复习。');
    }catch(cause){
      if(!controller.signal.aborted){
        setError(message(cause));
        setCanReconcile(cause instanceof Error&&['review_revision_conflict','review_card_version_conflict'].includes(cause.message));
        try{setPending(createReviewPendingStore(window.localStorage).read(input));}catch{setResult(null);}
      }
    }finally{if(request.current===controller)request.current=null;if(!controller.signal.aborted)setSaving(false);}
    if(confirmed&&!controller.signal.aborted)await load(queue);
  }
  function rate(rating:ReviewRating){
    const card=result?.items[0];
    if(!card||!result||!revealed||pending||foreignPending||request.current)return;
    void save({...(scope?{reviewScope:scope}:{}),workspaceId:card.workspaceId,learnerId:result.learnerId,flashcardId:card.flashcardId,flashcardVersionId:card.flashcardVersionId,
      baseRevision:card.revision,clientKey:crypto.randomUUID(),rating,reviewedAt:new Date().toISOString()});
  }
  const Container=embedded?'section':'main';
  const courseTitle=items.find(item=>item.id===workspaceId)?.title;
  const backHref=result?.returnHref??(scope?`/courses/${scope.courseId}?tab=cards`:deckId?`/flashcards/${workspaceId}/${deckId}?from=course`:`/courses/${workspaceId}?tab=cards&mode=flashcards`);
  return <Container className={`flashcard-review-page${inPlace?' flashcard-review-in-place':''}`}>
    {!embedded&&<header className="flashcard-heading"><>{courseReview?<Link className="study-back" href={backHref}><ArrowLeft size={18}/>{uiText("返回闪卡")}</Link>:<StudyBackLink/>}</><h1>{uiText("闪卡复习")}</h1></header>}
    {!embedded&&courseTitle&&<p className="review-course-name">{courseTitle}</p>}
    <div className="review-session-toolbar">{!flashcardId&&availableQueues.length>1&&<nav aria-label={uiText("复习队列")} className="learning-mode-switch review-queue-switch">{availableQueues.map(mode=><button key={mode} type="button" aria-pressed={queue===mode} disabled={loading||saving||!!pending} onClick={()=>{if(!inPlace){const url=new URL(window.location.href);url.searchParams.set('queue',mode);window.history.replaceState(null,'',url);}void load(mode);}} >{mode==='due'?uiText("到期复习"):uiText("学习新卡")}</button>)}</nav>}
    {reviewedCount>0&&!totals?<p role="status" className="learning-session-count">{uiText("已复习 {v0} 张",{v0:reviewedCount})}</p>:null}{onExit&&<button type="button" className="review-return-cards" disabled={saving||!!pending} onClick={onExit}>{uiText("查看闪卡")}</button>}</div>
    {notice?<p role="status" className="review-inline-error">{notice}</p>:null}
    {error?<div role="alert" className="mb-4 rounded-xl border border-line bg-paper p-4"><p>{uiText.error(error)}</p>{!pending?<button type="button" disabled={loading||saving} onClick={()=>void load(queue)} className="mt-3 min-h-11 text-pine underline">{uiText("重新读取队列")}</button>:null}</div>:null}
    {loading?<div role="status" aria-busy="true" className="review-loading">{uiText("正在读取复习队列…")}</div>:null}
    {!loading&&!foreignPending&&result?.items[0]&&(!pending||pending.flashcardVersionId===result.items[0].flashcardVersionId)?<ReviewCard key={`${result.items[0].flashcardVersionId}:${result.items[0].revision}`} card={result.items[0]} progress={totals&&totals[queue]>0?{label:queue==='new'?uiText('新卡'):uiText('复习'),current:Math.min(reviewedByQueue.current[queue]+1,totals[queue]),total:totals[queue]}:undefined} revealed={revealed} busy={saving||!!pending} onReveal={()=>setRevealed(true)} onRate={rate}/>:null}
    {foreignPending&&<section className="review-inline-error" role="status"><p>{uiText("另一次复习还有待确认评级。")}</p><Link href={`/reviews/${foreignPending.workspaceId}`}>{uiText("返回原复习确认")}</Link></section>}
    {pending?<section aria-label={uiText("待确认评级")} className="rounded-2xl border border-line bg-paper p-5">
      <h2 className="font-medium">{uiText("有一条评级尚待确认")}</h2>
      <p className="mt-3 text-sm">{uiText("原评级：")}{uiText(({again:'没想起',hard:'有点难',good:'记住了',easy:'很轻松'})[pending.rating])}{uiText("。请先确认保存结果。")}</p>
      {canReconcile?<p className="mt-3 text-sm">{uiText("重试不会重复保存。")}</p>:null}
      <button type="button" disabled={saving} onClick={()=>void save(pending,canReconcile)} className="mt-4 min-h-11 rounded-xl bg-pine px-5 py-2 text-white disabled:opacity-50">{saving?uiText("正在确认…"):canReconcile?uiText("核对原请求后重新读取"):uiText("重试确认原评级")}</button>
    </section>:!foreignPending&&!loading&&result&&!result.items.length?<section className="review-finished" aria-label={uiText("复习结果")}><h2>{reviewedCount>0?uiText("本次复习完成"):queue==='due'?uiText("暂无到期闪卡"):uiText("暂无待学新卡")}</h2>{!inPlace&&<NextLearningStep exclude={{kind:'review',workspaceId,queue,...(deckId?{deckId}:{})}}/>}</section>:null}
    {saving?<p role="status" aria-busy="true" className="mt-4 text-sm text-ink-soft">{uiText("正在保存，请稍候…")}</p>:null}
  </Container>;
}
function message(cause:unknown){
  const code=cause instanceof Error?cause.message:'';
  if(code==='learner_identity_changed')return '登录身份已变化。请回到学习记录确认身份后重新打开；原评级不会转交给新身份。';
  if(code==='review_request_busy')return '另一个页面正在确认评级，请等待它完成后重新读取。';
  if(code==='review_lock_unavailable'||code.startsWith('review_pending_'))return '无法安全保存或读取待确认评级，请检查浏览器存储权限。原记录不会被自动覆盖。';
  if(code==='not_found')return '当前身份无法访问此复习内容，或内容已被删除。';
  if(code==='review_revision_conflict'||code==='review_card_version_conflict')return '这张卡片或复习状态已变化，原请求未获确认。请保留原记录，勿重复评级。';
  if(code==='invalid_review_time')return '评级时间与卡片记录不一致，未能保存。请检查设备时间并保留原记录。';
  return '暂时无法确认结果，请重试。待确认评级会保留原时间和编号，不会自动重复提交。';
}
