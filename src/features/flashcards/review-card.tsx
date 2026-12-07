'use client';
import {useUiText} from '@/i18n/text';

import {FlashcardText} from './flashcard-text';
import React,{useEffect,useRef} from 'react';
import {learningShortcutBlocked} from '@/components/study/learning-card';
import {Button} from '@/components/ui/button';
import {ChevronDown,ExternalLink} from 'lucide-react';
import type {DueReview} from './review-due-module';
import type {ReviewRating} from './fsrs-adapter';

const ratings=[['again','没想起','重新学习'],['hard','有点难','费力才想起'],['good','记住了','正常想起'],['easy','很轻松','毫不费力']] as const;
export function ReviewCard({card,revealed,busy,onReveal,onRate,progress}:{card:DueReview;revealed:boolean;busy:boolean;onReveal:()=>void;onRate:(rating:ReviewRating)=>void;progress?:{label:string;current:number;total:number}}){
 const uiText = useUiText();

 const firstRating=useRef<HTMLButtonElement>(null),keyboardReveal=useRef(false),ratingLock=useRef(false);
 const hasAnswer=!!card.back.trim();
 useEffect(()=>{ratingLock.current=false;},[busy,card.flashcardVersionId,card.revision]);
 useEffect(()=>{if(revealed&&keyboardReveal.current){firstRating.current?.focus();keyboardReveal.current=false;}},[revealed]);
 function rate(rating:ReviewRating){if(!revealed||busy||!hasAnswer||ratingLock.current)return;ratingLock.current=true;onRate(rating);}
 const keyboard=useRef<(event:KeyboardEvent)=>void>(()=>{});
 keyboard.current=event=>{if(busy||learningShortcutBlocked(event))return;if(event.key===' '&&!revealed){event.preventDefault();keyboardReveal.current=true;onReveal();}else if(revealed&&/^[1-4]$/.test(event.key)){event.preventDefault();rate(ratings[Number(event.key)-1][0]);}};
 useEffect(()=>{const handler=(event:KeyboardEvent)=>keyboard.current(event);window.addEventListener('keydown',handler);return()=>window.removeEventListener('keydown',handler);},[]);
 return <section aria-label={uiText("当前复习卡片")} aria-busy={busy} className="review-session-card">
  <div className="review-face">{progress?<header className="review-card-progress"><span>{progress.label}</span><span aria-live="polite">{progress.current} / {progress.total}</span></header>:<span className="review-label">{uiText("问题")}</span>}<h2><FlashcardText text={card.front}/></h2>
   {revealed&&<div className="review-answer"><h3>{uiText("答案")}</h3><p><FlashcardText text={hasAnswer?card.back:uiText('暂无参考答案')}/></p>
    {card.formulaLatex&&<div className="review-formula" aria-label={uiText("公式")}><FlashcardText text={'$$'+card.formulaLatex+'$$'}/></div>}
   </div>}
  </div>
  {revealed&&(card.sourceRefs.length?<details className="review-sources"><summary>{uiText("来源")}<ChevronDown aria-hidden="true"/></summary><ul>{card.sourceRefs.map((source,index)=><li key={`${source.blockId}:${index}`}><a href={`/source-review/${source.documentVersionId}?block=${source.blockId}`} target="_blank" rel="noopener noreferrer">{uiText("查看资料依据")}{index+1}<ExternalLink aria-hidden="true"/><span className="sr-only">{uiText("（新标签页）")}</span></a></li>)}</ul></details>:<p className="review-source-missing">{uiText("暂无关联来源，请核对答案。")}</p>)}
  <div className="review-session-actions">
   {revealed?<fieldset className="rating-controls" disabled={busy||!hasAnswer}><legend>{uiText("回忆得怎么样？")}</legend><div className="learning-ratings">{ratings.map(([rating,label,detail])=><Button key={rating} ref={rating==='again'?firstRating:undefined} variant="outline" data-rating={rating} aria-label={uiText(label)} title={uiText(detail)} disabled={busy||!hasAnswer} onClick={()=>rate(rating)}>{uiText(label)}</Button>)}</div></fieldset>:<Button disabled={busy} onClick={event=>{keyboardReveal.current=event.detail===0;onReveal();}}>{uiText("显示答案")}</Button>}
  </div>
 </section>;
}
