'use client';
import {useUiText} from '@/i18n/text';

import {FlashcardText} from './flashcard-text';
import React,{useEffect,useState} from 'react';
import {ArrowLeft} from 'lucide-react';
import {notifyReviewChanged} from './review-events';
import {AICheckButton} from '../courses/ai-check-panel';
import {ReviewLayout} from '@/components/study/review-layout';
import {readCardReview,activateGeneratedCard,type CardReview} from './card-review-client';

export function FlashcardReviewPanel({workspaceId,versionId,courseReview=false}:{workspaceId:string;versionId:string;courseReview?:boolean}){
 return <ReviewContent key={`${workspaceId}:${versionId}`} workspaceId={workspaceId} versionId={versionId} courseReview={courseReview}/>;
}
function ReviewContent({workspaceId,versionId,courseReview}:{workspaceId:string;versionId:string;courseReview:boolean}){
 const uiText = useUiText();

 const [card,setCard]=useState<CardReview|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const [busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError('');setCard(null);
  void readCardReview({workspaceId,versionId,signal:controller.signal}).then(value=>{if(!controller.signal.aborted)setCard(value);})
   .catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'读取失败，请重试。');})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return ()=>controller.abort();
 },[workspaceId,versionId,revision]);
 async function confirm(){
  if(!card||busy||!card.canConfirm)return;
  setBusy(true);setError('');
  try{await activateGeneratedCard(card);setCard({...card,status:'ready',canConfirm:false});notifyReviewChanged(workspaceId);}
  catch(error){setError(error instanceof Error?error.message:'确认失败，请重试。');}
  finally{setBusy(false);}
 }
 return <main className="study-shell study-review-page review-flashcard-check">
  <a href={courseReview?`/courses/${workspaceId}?tab=cards&mode=flashcards`:`/flashcards/${workspaceId}`} className="review-back"><ArrowLeft aria-hidden="true"/>{uiText("返回闪卡")}</a>
  <h1 className="my-4 text-2xl font-semibold">{uiText("闪卡")}</h1>
  {loading?<p role="status" aria-busy="true">{uiText("正在读取闪卡和资料依据…")}</p>:null}
  {error?<p role="alert" className="my-4">{uiText.error(error)}</p>:null}
  {!loading&&error?<button disabled={busy} className="my-4 min-h-11 text-pine underline disabled:opacity-50" onClick={()=>setRevision(v=>v+1)}>{uiText("重新读取状态")}</button>:null}
  {card?<FlashcardReviewCard card={card} busy={busy} onConfirm={()=>void confirm()}/>:null}
 </main>;
}
export function FlashcardReviewCard({card,busy,onConfirm}:{card:CardReview;busy:boolean;onConfirm():void}){
 const uiText = useUiText();

 return <ReviewLayout sourceLabel="来源" sourceIntro="" source={<section aria-label={uiText("资料依据")}>
   {card.sources.length?card.sources.map(s=><blockquote key={`${s.blockId}:${s.sourceHash}`} className="mt-3 border-l-2 border-pine pl-4">
    <p className="whitespace-pre-wrap">{s.quote}</p>
    {s.available?<a className="inline-flex min-h-11 items-center text-pine underline" href={`/source-review/${s.documentVersionId}?block=${s.blockId}`} target="_blank" rel="noopener noreferrer">{uiText("查看第")}{s.pageNumber} {uiText("页原文")}<span className="sr-only">{uiText("（新标签页）")}</span></a>:<p role="status">{uiText("原文目前不可用，暂不能确认。")}</p>}
   </blockquote>):<p>{uiText("暂无资料引用。")}</p>}
  </section>}><article className="space-y-5 break-words">
  <p className="text-sm text-ink-soft">{card.origin==='ai'?uiText("AI 生成"):uiText("手动创建")} · {card.status==='ready'?uiText("可复习"):card.status==='suspended'?uiText("已暂停"):uiText("待开始")}</p>
  <section className="review-check-question"><h2>{uiText("问题")}</h2><p className="mt-2 whitespace-pre-wrap text-xl"><FlashcardText text={card.front}/></p></section>
  <section className="review-check-answer"><h2>{uiText("答案")}</h2><p className="mt-2 whitespace-pre-wrap"><FlashcardText text={card.back}/></p></section>

  <div className="review-card-actions"><AICheckButton label={uiText("AI 复核")} workspaceId={card.workspaceId} learnerId={card.learnerId} target={{kind:'flashcard',id:card.cardId,version:card.versionId}}/><a href={`/flashcards/${card.workspaceId}/${card.deckId}`}>{uiText("编辑")}</a></div>
  {card.canConfirm?<div className="space-y-3">
   <button className="min-h-11 rounded-xl bg-pine px-5 py-2 text-white disabled:opacity-50" disabled={busy} onClick={onConfirm}>{busy?uiText("正在准备…"):uiText("加入复习")}</button>
  </div>:card.status==='ready'?<a className="inline-flex min-h-11 items-center rounded-xl bg-pine px-5 text-white" href={`/reviews/${card.workspaceId}?queue=new&deck_id=${card.deckId}`}>{uiText("开始复习")}</a>:<p>{uiText("暂时无法确认，请刷新后重试。")}</p>}
 </article></ReviewLayout>;
}
