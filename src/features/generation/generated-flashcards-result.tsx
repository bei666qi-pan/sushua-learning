'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {FlashcardText} from '../flashcards/flashcard-text';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {ChevronDown,FileText,PenLine} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {activateGeneratedCard,readCardReview,type CardReview} from '../flashcards/card-review-client';
import {originalDisplayText} from '../learning/original-display';
import {notifyReviewChanged} from '../flashcards/review-events';
import {updateCard} from '../flashcards/deck-manage-client';
import {AICheckButton} from '../courses/ai-check-panel';
import {Dialog,DialogContent,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {Textarea} from '@/components/ui/textarea';
import {ReviewPanel} from '../flashcards/review-panel';

export function GeneratedFlashcardsResult({workspaceId,learnerId,versionIds,partial=false,onStartReview,onRegenerate}:{workspaceId:string;learnerId:string;jobId:string;versionIds:string[];partial?:boolean;onStartReview?:()=>void;onRegenerate?:()=>void}){
 const uiText = useUiText();

 const [cards,setCards]=useState<CardReview[]>([]),[busy,setBusy]=useState(false),[completed,setCompleted]=useState(0),[error,setError]=useState(''),[editing,setEditing]=useState<{card:CardReview;front:string;back:string}>(),[saving,setSaving]=useState(false);
 const [reviewDeck,setReviewDeck]=useState('');
 const active=useRef<AbortController|null>(null),ids=versionIds.join(',');
 const read=useCallback(async(signal:AbortSignal)=>{
  const result:CardReview[]=[];
  const versions=ids.split(',');
  for(let index=0;index<versions.length;index+=3){
   const page=await Promise.all(versions.slice(index,index+3).map(async versionId=>{const card=await readCardReview({workspaceId,versionId,signal});if(card.currentVersionId&&card.currentVersionId!==versionId){const current=await readCardReview({workspaceId,versionId:card.currentVersionId,signal});if(current.cardId!==card.cardId)throw Error('卡片已变化，请重新读取。');return current;}return card;}));
   if(page.some(card=>card.learnerId!==learnerId))throw Error('学习身份已变化，请重新打开。');
   result.push(...page);
  }
  return result;
 },[workspaceId,learnerId,ids]);
 const state=useResumableRead(read,setCards);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function start(){
  if(active.current||!cards.length)return;
  const controller=new AbortController();active.current=controller;setBusy(true);setError('');setCompleted(0);
  try{
   for(let index=0;index<cards.length;index+=3){
    const outcomes=await Promise.allSettled(cards.slice(index,index+3).map(async card=>{
     controller.signal.throwIfAborted();
     if(card.status!=='ready'){if(!card.canConfirm)throw Error('有闪卡暂不可用，请重新读取。');await activateGeneratedCard(card,(url,init)=>fetch(url,{...init,signal:controller.signal}));}
     controller.signal.throwIfAborted();
     setCards(items=>items.map(item=>item.versionId===card.versionId?{...item,status:'ready',canConfirm:false}:item));
     setCompleted(value=>value+1);
    }));
    const failed=outcomes.find(outcome=>outcome.status==='rejected');
    if(failed?.status==='rejected')throw failed.reason;
   }
   controller.signal.throwIfAborted();notifyReviewChanged(workspaceId);
   if(onStartReview)await onStartReview();else setReviewDeck(cards[0].deckId);
  }catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'暂时无法开始复习，请重试。');}
  finally{if(active.current===controller)active.current=null;if(!controller.signal.aborted)setBusy(false);}
 }
 async function save(){
  if(!editing||saving)return;setSaving(true);setError('');
  try{await updateCard({workspaceId,learnerId,cardId:editing.card.cardId,baseVersionId:editing.card.versionId,front:editing.front,back:editing.back});setEditing(undefined);notifyReviewChanged(workspaceId);await state.reload();}
  catch(cause){setError(cause instanceof Error?cause.message:'保存未完成，请重试。');}finally{setSaving(false);}
 }
 const canStart=cards.length>0&&cards.every(card=>card.status==='ready'||card.canConfirm);
 if(reviewDeck)return <div className="review-generated-result"><ReviewPanel workspaceId={workspaceId} expectedLearnerId={learnerId} deckId={reviewDeck} initialQueue="new" onExit={()=>setReviewDeck('')} embedded inPlace/></div>;
 return <div className="review-generated-result" aria-busy={state.loading||busy}>
  <header className="review-generated-heading"><h3>{uiText("闪卡")}<small>{versionIds.length} {uiText("张")}</small></h3>{partial&&<span className="review-generated-status">{uiText("部分完成")}</span>}</header>
  {state.loading&&!cards.length&&<p role="status">{uiText("正在读取闪卡…")}</p>}
  {state.error&&<div role="alert"><p>{uiText.error(state.error)}</p><Button variant="ghost" onClick={()=>void state.reload()}>{uiText("重试")}</Button></div>}
  {cards.map((card,index)=><details key={card.versionId} open={index===0} className="review-generated-card">
   <summary><span className="review-card-number" aria-hidden="true">{index+1}</span><span><FlashcardText text={card.front}/></span><ChevronDown aria-hidden="true"/></summary>
   <div className="review-generated-content">
    <div className="review-generated-answer"><span>{uiText("答案")}</span><p><FlashcardText text={card.back}/></p></div>
    <div className="review-generated-tools">
     {card.sources.length>0&&<details className="review-generated-source"><summary><FileText aria-hidden="true"/>{uiText("来源")}<ChevronDown aria-hidden="true"/></summary>{card.sources.map(source=><blockquote key={source.blockId}><p>{originalDisplayText(source.quote)}</p>{source.available?<a href={`/source-review/${source.documentVersionId}?block=${source.blockId}`} target="_blank" rel="noreferrer">{uiText("查看原文")}</a>:<p>{uiText("来源暂不可用")}</p>}</blockquote>)}</details>}
     <div className="review-card-actions"><AICheckButton label={uiText("AI 复核")} workspaceId={workspaceId} learnerId={learnerId} target={{kind:'flashcard',id:card.cardId,version:card.versionId}} onApplied={()=>void state.reload()}/><Button variant="ghost" onClick={()=>setEditing({card,front:card.front,back:card.back})}><PenLine data-icon="inline-start"/>{uiText("编辑")}</Button></div>
    </div>
   </div>
   {card.status!=='ready'&&!card.canConfirm&&<p role="alert">{uiText("此闪卡暂不可用，请重新读取或编辑。")}</p>}
  </details>)}
  <footer className="review-generated-actions"><Button disabled={!canStart||busy||!!state.error} onClick={()=>void start()}>{busy?uiText("正在准备 {v0}/{v1}…", {v0: String(completed),v1: String(cards.length)}):uiText("开始复习")}</Button>{onRegenerate&&<Button variant="ghost" disabled={busy||state.loading||!!state.error} onClick={onRegenerate}>{uiText("再生成一组")}</Button>}</footer>
  <Dialog open={!!editing} onOpenChange={open=>{if(!open&&!saving)setEditing(undefined);}}><DialogContent><DialogHeader><DialogTitle>{uiText("编辑闪卡")}</DialogTitle></DialogHeader><label className="review-card-edit-field">{uiText("问题")}<Textarea value={editing?.front??''} onChange={event=>setEditing(value=>value?{...value,front:event.target.value}:value)} disabled={saving}/></label><label className="review-card-edit-field">{uiText("答案")}<Textarea value={editing?.back??''} onChange={event=>setEditing(value=>value?{...value,back:event.target.value}:value)} disabled={saving}/></label><Button disabled={saving||!editing?.front.trim()||!editing?.back.trim()||editing.front.trim()===editing.card.front&&editing.back.trim()===editing.card.back} onClick={()=>void save()}>{saving?uiText("正在保存…"):uiText("保存")}</Button>{error&&<p role="alert">{uiText.error(error)}</p>}</DialogContent></Dialog>
  {error&&<p role="alert">{uiText.error(error)}</p>}
 </div>;
}
