'use client';
import {useUiText} from '@/i18n/text';

import {QuestionExplanation} from './question-explanation';
import {QuestionText} from './question-text';
import {OriginalFigures} from './original-figures';
import React,{useEffect,useRef,useState} from 'react';
import {LearningCard,RatingButton,learningShortcutBlocked} from '@/components/study/learning-card';
import type {StudyQuestionData} from './study-model';

type Rating='again'|'good';
type Mark={signature:string;rating:Rating};
type Progress={visibleSignature?:string;version:1;ids:string[];index:number;revealed:boolean;marks:Record<string,Mark>};
const signature=(q:StudyQuestionData)=>JSON.stringify([q.versionId,q.type,q.stem,q.options,q.answer,q.explanation,q.answerOrigin]);
function fresh(questions:StudyQuestionData[]):Progress{return {version:1,ids:questions.map(q=>q.versionId),index:0,revealed:false,marks:{}};}
function restore(raw:string|null,questions:StudyQuestionData[]):Progress{
 const base=fresh(questions);if(!raw)return base;
 let p:Progress;try{p=JSON.parse(raw);}catch{return base;}
 if(!p||p.version!==1||!Array.isArray(p.ids)||!Number.isSafeInteger(p.index)||p.index<0||!p.marks||typeof p.marks!=='object')return base;
 const byId=new Map(questions.map(q=>[q.versionId,q]));
 const marks:Record<string,Mark>={};for(const q of questions){const m=p.marks[q.versionId];if(m&&['again','good'].includes(m.rating)&&m.signature===signature(q))marks[q.versionId]=m;}
 const ids=[...new Set(p.ids.filter(id=>typeof id==='string'&&byId.has(id)))];if(!ids.length)return base;
 const current=p.ids[p.index];const index=Math.max(0,ids.indexOf(current));
 return {version:1,ids,index,revealed:p.revealed===true&&!!byId.get(current)&&p.visibleSignature===signature(byId.get(current)!),marks};
}
export function RecallPanel({questions,storageKey,active,blocked=false,onPending,sources}:{questions:StudyQuestionData[];storageKey:string;active:boolean;blocked?:boolean;onPending:(pending:boolean)=>void;sources?:(q:StudyQuestionData,answered:boolean)=>React.ReactNode}){
 const uiText = useUiText();

 const [progress,setProgress]=useState<Progress>(()=>fresh(questions)),[ready,setReady]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const pending=useRef<Progress|null>(null),current=useRef(progress),firstRating=useRef<HTMLButtonElement>(null),heading=useRef<HTMLHeadingElement>(null),keyboardFlip=useRef(false),focusNext=useRef(false);
 const key=`sushua:recall:v1:${storageKey}`;
 const [reload,setReload]=useState(0);
 useEffect(()=>{pending.current=null;onPending(false);setReady(false);setError('');try{const restored=restore(window.localStorage.getItem(key),questions);current.current=restored;setProgress(restored);setReady(true);}catch{setError('无法读取本机回忆进度，请检查浏览器存储后重试。');}},[key,questions,reload,onPending]);
 const byId=new Map(questions.map(q=>[q.versionId,q]));const list=progress.ids.flatMap(id=>byId.get(id)??[]),q=list[progress.index];
 const rated=list.filter(item=>progress.marks[item.versionId]);const forgotten=list.filter(item=>progress.marks[item.versionId]?.rating==='again');
 const finished=list.length>0&&rated.length===list.length;
 const hasAnswer=!!q?.answer.some(answer=>answer.trim());
 function save(next:Progress){
  const visible=questions.find(item=>item.versionId===next.ids[next.index]);next={...next,visibleSignature:visible?signature(visible):undefined};
  try{window.localStorage.setItem(key,JSON.stringify(next));current.current=next;setProgress(next);pending.current=null;onPending(false);setError('');return true;}
  catch{pending.current=next;onPending(true);setError('本机进度尚未保存，请重试。当前卡片已保留。');return false;}
 }
 function move(index:number){if(!ready||blocked||pending.current||index<0||index>=list.length)return;save({...current.current,index,revealed:false});}
 function reveal(){if(!ready||blocked||pending.current||!q)return;save({...current.current,revealed:true});}
 function rate(rating:Rating){
  if(blocked||pending.current||!q||!hasAnswer||!current.current.revealed||current.current.marks[q.versionId])return;
  const marks={...current.current.marks,[q.versionId]:{signature:signature(q),rating}};
  const nextIndex=list.findIndex((item,i)=>i>progress.index&&!marks[item.versionId]);const firstUnrated=list.findIndex(item=>!marks[item.versionId]);
  if(save({...current.current,marks,index:nextIndex>=0?nextIndex:firstUnrated>=0?firstUnrated:progress.index,revealed:false})){setNotice(firstUnrated<0?'本轮回忆已保存':rating==='good'?'已记住，继续下一张':'已标记，稍后再练');focusNext.current=true;}
 }
 function restart(onlyForgotten=false){if(blocked||pending.current)return;const next=fresh(onlyForgotten?forgotten:questions);if(save(next))setNotice('新一轮回忆已开始');}
 useEffect(()=>{if(focusNext.current){heading.current?.focus();focusNext.current=false;}},[q?.versionId,finished]);
 const shortcut=useRef<(event:KeyboardEvent)=>void>(()=>{});
 shortcut.current=event=>{if(!active||blocked||pending.current||!ready||finished||learningShortcutBlocked(event))return;if(event.key===' '&&!progress.revealed){event.preventDefault();keyboardFlip.current=true;reveal();}else if(progress.revealed&&['1','2'].includes(event.key)){event.preventDefault();rate(event.key==='1'?'again':'good');}else if(event.key==='ArrowLeft'){event.preventDefault();move(progress.index-1);}else if(event.key==='ArrowRight'){event.preventDefault();move(progress.index+1);}};
 useEffect(()=>{const handle=(event:KeyboardEvent)=>shortcut.current(event);window.addEventListener('keydown',handle);return()=>window.removeEventListener('keydown',handle);},[]);
 useEffect(()=>{if(progress.revealed&&keyboardFlip.current){firstRating.current?.focus();keyboardFlip.current=false;}},[progress.revealed]);
 useEffect(()=>{if(!error)return;const warn=(event:BeforeUnloadEvent)=>{if(pending.current){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[error]);
 const locked=blocked||!!pending.current||!ready;
 return <div className="recall-study" aria-label={uiText("题库回忆")}>
  <div className="learning-session-meta"><span>{uiText("回忆练习")}<small>{uiText("仅保存在本机")}</small></span><span>{rated.length} / {list.length} {uiText("已回忆")}</span></div>
  <div className="learning-progress" role="progressbar" aria-label={uiText("本轮回忆进度")} aria-valuemin={0} aria-valuemax={list.length||1} aria-valuenow={rated.length}><span style={{width:`${list.length?rated.length/list.length*100:0}%`}}/></div>
  {error&&<div role="alert" className="learning-error">{uiText.error(error)}<button type="button" onClick={()=>pending.current?save(pending.current):setReload(n=>n+1)}>{pending.current?uiText("重试保存"):uiText("重新读取")}</button></div>}
  <p role="status" className="learning-notice">{notice}</p>
  {!ready&&!error?<p role="status">{uiText("正在读取回忆进度…")}</p>:finished?<section className="learning-complete" aria-label={uiText("回忆小结")}><span className="learning-complete-icon" aria-hidden="true">✓</span><h2 tabIndex={-1} ref={heading}>{uiText("这一轮回忆完成了")}</h2><p>{uiText("共回忆")}{rated.length} {uiText("张 · 记住了")}{rated.length-forgotten.length} {uiText("张 · 没想起")}{forgotten.length} {uiText("张")}</p><div>{forgotten.length>0&&<button className="study-button" disabled={locked} onClick={()=>restart(true)}>{uiText("再练没想起的")}</button>}<button className="study-outline-button" disabled={locked} onClick={()=>restart()}>{uiText("再来一轮")}</button></div></section>:q?<>
   <div className="learning-card-transition" key={q.versionId}><LearningCard label={uiText("回忆卡片")} revealed={progress.revealed}>
    <div className="learning-card-meta"><span>{progress.index+1} / {list.length}</span><span>{q.chapter}</span></div>
    <h2 ref={heading} tabIndex={-1}><QuestionText text={q.stem}/></h2>{q.hasOriginalFigures&&<OriginalFigures key={q.versionId} versionId={q.versionId}/>}
    {!progress.revealed&&q.options.length>0&&<ol className="recall-options">{q.options.map(option=><li key={option.value}><span>{option.value}</span>{option.label}</li>)}</ol>}
    {progress.revealed?<div className="learning-card-answer"><h3>{q.answerOrigin==='ai_solved'?uiText("AI 补充参考答案"):uiText("参考答案")}</h3><div className={`learning-answer-text ${q.answer.join('').length>160?'is-prose':''}`}>{hasAnswer?q.answer.map(answer=>{const option=q.options.find(o=>o.value===answer);return <p key={answer}>{option?`${answer}  ${option.label}`:answer}</p>}):<p>{uiText("暂无参考答案")}</p>}</div><QuestionExplanation question={q} className="learning-explanation"/>{sources?.(q,true)}</div>:null}
   </LearningCard></div>
   <div className="learning-actions recall-actions">{progress.revealed?<div className="learning-ratings two-ratings"><RatingButton buttonRef={firstRating} rating="again" label={uiText("没想起")} disabled={locked||!hasAnswer||!!progress.marks[q.versionId]} onClick={()=>rate('again')}/><RatingButton rating="good" label={uiText("记住了")} disabled={locked||!hasAnswer||!!progress.marks[q.versionId]} onClick={()=>rate('good')}/></div>:<><p className="learning-hint">{uiText("先想一想，再看答案")}<span className="learning-key-hint"> {uiText("· 空格揭晓")}</span></p><button type="button" className="study-button learning-reveal" disabled={locked} onClick={event=>{keyboardFlip.current=event.detail===0;reveal();}}>{uiText("显示答案")}</button></>}
    {progress.marks[q.versionId]&&<p className="learning-hint">{progress.marks[q.versionId].rating==='good'?uiText("已记住"):uiText("已标记为没想起")}</p>}
    <nav className="learning-card-nav" aria-label={uiText("回忆翻页")}><button type="button" disabled={locked||progress.index===0} onClick={()=>move(progress.index-1)}>{uiText("上一张")}</button><span>{progress.index+1} / {list.length}</span><button type="button" disabled={locked||progress.index===list.length-1} onClick={()=>move(progress.index+1)}>{uiText("下一张")}</button></nav>
   </div>
  </>:ready?<p className="learning-empty">{uiText("暂无可回忆的题目")}</p>:null}
 </div>;
}
