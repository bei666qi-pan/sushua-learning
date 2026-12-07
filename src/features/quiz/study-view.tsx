'use client';
import {useUiText} from '@/i18n/text';

import {QuestionExplanation} from './question-explanation';
import {saveLearningPreferences,readLearningContinuity} from '@/features/continuity/client';
import {useStudyLibrary} from '@/features/workspace/use-study-library';
import type {LearningTarget} from '@/features/continuity/model';
import {NextLearningStep} from '@/features/continuity/next-step';
import React,{useCallback,useContext,useEffect,useId,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import Link from 'next/link';
import {ListOrdered} from 'lucide-react';
import {LoadingState} from '@/components/ui/loading-state';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {AnnotatedQuestion,type AnnotationSource} from '../annotations/question';
import {RecallPanel} from './recall-panel';
import {QuestionText} from './question-text';
import {OriginalFigures} from './original-figures';
import {LearningToolbarContext,LearningModeToolbarContext} from '../learning/learning-toolbar';
import {StudyBackLink} from '@/components/study/app-shell';
import {MoreMenu} from '@/components/study/primitives';
import {TYPE_LABEL,type QType} from '@/lib/types';
import {studyList,randomOrder,type StudyAnswer,type StudyPosition,type StudyQuestionData} from './study-model';

export function StudyQuestion({question:q,selected,disabled,onChange,correctness}:{question:StudyQuestionData;selected:string[];disabled:boolean;onChange(value:string[]):void;correctness?:string}){
 const uiText = useUiText();

 const answered=correctness!==undefined;
 const options=q.type==='judge'?[{value:'对',label:uiText('✓ 对')},{value:'错',label:uiText('✗ 错')}]:q.options;
 return <fieldset disabled={disabled} className="study-question-fieldset mt-4"><legend className="mt-4 text-lg leading-relaxed font-medium whitespace-pre-wrap"><QuestionText text={q.stem}/></legend>
 <div className={q.type==='judge'?'mt-4 grid grid-cols-2 gap-3':'mt-4 space-y-2'}>{options.map(option=>{
  const chosen=selected.includes(option.value),hasSolution=q.answer.length>0;
  const correct=answered&&(hasSolution?q.answer.includes(option.value):correctness==='correct'&&chosen);
  const wrong=answered&&chosen&&(hasSolution?!correct:q.type!=='multiple'&&correctness==='incorrect');
  const color=correct?'border-ok bg-ok-soft':wrong?'border-bad bg-bad-soft':chosen?'border-pine bg-pine-soft':answered?'border-line bg-card':'border-line bg-paper hover:border-pine';
  return <label key={option.value} data-result={correct?'correct':wrong?'incorrect':undefined} className={`study-quiz-choice flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-left text-sm sm:text-base ${color} ${disabled?'':'cursor-pointer'}`}>
   <input className="sr-only study-choice-input" type={q.type==='multiple'?'checkbox':'radio'} name={q.versionId} checked={chosen} value={option.value} onChange={()=>onChange(q.type==='multiple'?chosen?selected.filter(v=>v!==option.value):[...selected,option.value]:[option.value])}/>
   {q.type!=='judge'&&<span aria-hidden="true" className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium ${correct?'border-ok bg-ok text-white':wrong?'border-bad bg-bad text-white':chosen?'border-pine bg-pine text-white':'border-line-strong text-ink-soft'}`}>{option.value}</span>}
   <span className="whitespace-pre-wrap leading-relaxed"><QuestionText text={option.label}/></span><span className="study-choice-result ml-auto" aria-label={correct?uiText("正确选项"):wrong?uiText("所选错误项"):undefined} aria-hidden={!correct&&!wrong}>{correct?'✓':wrong?'×':''}</span>
  </label>;
 })}</div></fieldset>;
}

type Props={continuityTarget?:LearningTarget;returnHref?:string;annotationSource?:AnnotationSource;recallKey?:string;active?:boolean;embedded?:boolean;draftKey?:string;title:string;titleSummary?:string;questions:StudyQuestionData[];answers:Record<string,StudyAnswer>;position:StudyPosition;onPosition(value:StudyPosition):void;onSubmit(q:StudyQuestionData,selected:string[],self?:boolean,feedbackId?:string):Promise<void>;written?(q:StudyQuestionData,value:string,onChange:(value:string)=>void,onConfirm:(self:boolean,feedbackId?:string)=>void,onReveal:()=>void,disabled:boolean):React.ReactNode;onRestart(ids?:string[]):Promise<void>;onComplete():Promise<void>;completed?:boolean;pending?:boolean;error?:string;onRetry?():void;modeActions?:React.ReactNode;menuItems?:(navigate:(action:()=>void)=>void)=>React.ReactNode;assist(q:StudyQuestionData,answered:boolean,selected:string[]):React.ReactNode;sources?(q:StudyQuestionData,answered:boolean):React.ReactNode;};
export function StudyView(props:Props){return <StudyViewContent key={props.recallKey??props.draftKey??props.title} {...props}/>;}
function StudyViewContent(props:Props){
 const uiText = useUiText();

 const {learnerId:modeLearner}=useStudyLibrary(true);
 const [mode,setMode]=useState<'quiz'|'recall'>('quiz'),[recallPending,setRecallPending]=useState(false);
 const modeTouched=useRef(false);
 const modeKey=props.recallKey?`sushua:recall-mode:${props.recallKey}`:undefined;
 useEffect(()=>{if(modeKey)try{setMode(window.localStorage.getItem(modeKey)==='recall'?'recall':'quiz');}catch{}},[modeKey]);
 useEffect(()=>{if(!modeLearner||!modeKey)return;try{if(localStorage.getItem(modeKey)!==null)return;}catch{}let alive=true;void readLearningContinuity(modeLearner).then(s=>{if(alive&&!modeTouched.current&&s.preferences.value.studyMode)setMode(s.preferences.value.studyMode);}).catch(()=>{});return()=>{alive=false;};},[modeLearner,modeKey]);
 const toolbar=useContext(LearningToolbarContext);
 const modeToolbar=useContext(LearningModeToolbarContext);
 const {questions,answers,position,onPosition}=props;
 const list=useMemo(()=>studyList(questions,position),[questions,position]);
 const index=Math.min(position.index,Math.max(0,list.length-1)),q=list[index],record=q?answers[q.versionId]:undefined;
 const [figureReady,setFigureReady]=useState<string|null>(null);
 const figuresReady=useCallback((ready:boolean)=>setFigureReady(ready?q?.versionId??null:null),[q?.versionId]);
 const [annotatingVersion,setAnnotatingVersion]=useState<string|null>(null);
 const annotating=annotatingVersion===q?.versionId;
 const annotationMode=useCallback((active:boolean)=>setAnnotatingVersion(active?q?.versionId??null:null),[q?.versionId]);
 const [draft,setDraft]=useState<{id:string;values:string[];revealed:boolean}>({id:'',values:[],revealed:false});
 const [directoryOpen,setDirectoryOpen]=useState(false),directoryTrigger=useRef<HTMLButtonElement>(null);
 const [query,setQuery]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[memoLimit,setMemoLimit]=useState(60),[answersOnly,setAnswersOnly]=useState(false);
 useEffect(()=>{if(!props.draftKey)return;try{const value=JSON.parse(localStorage.getItem(props.draftKey)??sessionStorage.getItem(props.draftKey)??'null');if(value&&typeof value.id==='string'&&Array.isArray(value.values)&&value.values.every((v:unknown)=>typeof v==='string'))setDraft(value);}catch{}},[props.draftKey]);
 useEffect(()=>{if(!props.draftKey||!draft.id)return;try{localStorage.setItem(props.draftKey,JSON.stringify(draft));}catch{}},[draft,props.draftKey]);
 const [confirmation,setConfirmation]=useState<{title:string;description:string;confirmLabel:string;cancelLabel:string;action:()=>void}|null>(null);
 const dialog=useRef<HTMLDialogElement>(null),confirmationOpener=useRef<HTMLElement|null>(null);
 const dialogTitle=useId(),dialogDescription=useId();
 useEffect(()=>{if(confirmation&&!dialog.current?.open)dialog.current?.showModal();},[confirmation]);
 function requestConfirmation(value:NonNullable<typeof confirmation>,opener?:HTMLElement|null){confirmationOpener.current=opener??document.activeElement as HTMLElement|null;setConfirmation(value);}
 function closeConfirmation(confirmed=false){const action=confirmation?.action;dialog.current?.close();setConfirmation(null);const opener=confirmationOpener.current;const menu=opener?.closest('details');(menu&&!menu.open?menu.querySelector('summary'):opener)?.focus();if(confirmed)action?.();}
 const lock=useRef(false),completedRequest=useRef(false);
 const selected=record?.selected??(draft.id===q?.versionId?draft.values:[]);
 const revealed=Boolean(record)||draft.id===q?.versionId&&draft.revealed;
 const answered=Boolean(record?.correctness),disabled=busy||!!props.pending||answered||!!record||!!q?.hasOriginalFigures&&figureReady!==q.versionId;
 const chapters=[...new Set(questions.map(q=>q.chapter).filter((x):x is string=>!!x))];
 const wrong=list.filter(q=>['incorrect','partial'].includes(answers[q.versionId]?.correctness??''));
 const done=list.filter(q=>answers[q.versionId]?.correctness!==undefined),correct=done.filter(q=>answers[q.versionId]?.correctness==='correct');
 const roundDone=list.length>0&&done.length===list.length;
 const scopeDone=position.wrongOnly?roundDone:questions.length>0&&questions.every(q=>answers[q.versionId]?.correctness!==undefined);
 const dirty=!record&&draft.id===q?.versionId&&(draft.values.some(Boolean)||draft.revealed);
 const update=(patch:Partial<StudyPosition>)=>onPosition({...position,...patch});
 const completion=useRef(props.onComplete);completion.current=props.onComplete;
 useEffect(()=>{
  if(mode==='recall'||props.active===false)return;if(!scopeDone){completedRequest.current=false;return;}if(props.pending||props.completed||completedRequest.current)return;
  completedRequest.current=true;void completion.current().catch(()=>{});
 },[scopeDone,props.pending,props.completed,props.active,mode]);
 async function run(action:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setError('');try{await action();}catch(e){setError(e instanceof Error&&/[\u4e00-\u9fff]/.test(e.message)?e.message:'操作未完成，请重试。');}finally{lock.current=false;setBusy(false);}}
 function submit(values=selected,self?:boolean,feedbackId?:string){if(!q||record||props.pending||annotating)return;void run(()=>props.onSubmit(q,values,self,feedbackId));}
 function change(values:string[]){if(disabled||!q||annotating&&!['fill','short'].includes(q.type))return;setDraft({id:q.versionId,values,revealed:false});if(q.gradingMode!=='self'&&(q.type==='single'||q.type==='judge'))submit(values);}
 function leave(action:()=>void,opener?:HTMLElement|null){if(busy||props.pending)return;const proceed=()=>{setDraft({id:'',values:[],revealed:false});action();};if(dirty){requestConfirmation({title:'当前答案尚未提交',description:'切换后，本题未提交的答案将被清除。你可以继续作答，或放弃后切换。',confirmLabel:'放弃并切换',cancelLabel:'继续作答',action:proceed},opener);return;}proceed();}
 function move(next:number,opener?:HTMLElement|null){if(next<0||next>=list.length)return;leave(()=>update({index:next}),opener);}
 function reveal(){if(q)setDraft({id:q.versionId,values:selected,revealed:true});}
 function restart(ids?:string[]){leave(()=>void run(async()=>{await props.onRestart(ids);update({index:0,tab:'quiz',wrongOnly:!!ids,wrongRound:ids??[],order:position.shuffle?randomOrder(questions):position.order});}));}
 const keyboard=useRef<(e:KeyboardEvent)=>void>(()=>{});keyboard.current=(event)=>{
  if(annotating||confirmation||props.active===false||position.tab!=='quiz'||!q||event.altKey||event.ctrlKey||event.metaKey||busy||props.pending)return;
  const target=event.target as HTMLElement;if(target?.closest?.('input,textarea,select,button,summary,[contenteditable=true],[role=dialog]'))return;
  if(mode==='recall')return;
  if(event.key==='ArrowLeft'){event.preventDefault();move(index-1);}else if(event.key==='ArrowRight'){event.preventDefault();move(index+1);}else if(event.key==='Enter'){
   event.preventDefault();if(q.type==='multiple'&&q.gradingMode!=='self'&&!record&&selected.length)submit();else if(['fill','short'].includes(q.type)&&!revealed)reveal();else move(index+1);
  }else if(/^[1-8]$/.test(event.key)&&!record){const option=q.type==='judge'?['对','错'][Number(event.key)-1]:q.options[Number(event.key)-1]?.value;if(option){event.preventDefault();change(q.type==='multiple'?selected.includes(option)?selected.filter(v=>v!==option):[...selected,option]:[option]);}}
 };
 useEffect(()=>{const key=(e:KeyboardEvent)=>keyboard.current(e);window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
 useEffect(()=>{if(!dirty)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty]);
 const entries=position.tab==='wrong'?wrong:position.tab==='search'?questions.filter(q=>[q.stem,q.chapter??'',...q.options.map(o=>o.label)].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())):list;
 const nextChapter=chapters[chapters.indexOf(position.chapter)+1];
 const Container=props.embedded?'section':'main';
 function switchMode(value:'quiz'|'recall'){modeTouched.current=true;if(busy||props.pending||recallPending||props.error)return;try{window.localStorage.setItem(modeKey!,value);setMode(value);if(modeLearner)void saveLearningPreferences(modeLearner,{studyMode:value}).catch(()=>{});setError('');}catch{setError('学习方式未能保存，请检查浏览器存储后重试。');}}
 const menuTriggerText=props.embedded?'更多功能':undefined;
 const extraMenuItems=props.menuItems?.(leave);
 const menu=mode==='recall'?<MoreMenu label={uiText("更多学习功能")} triggerText={menuTriggerText}><button disabled={busy||props.pending||recallPending} onClick={()=>switchMode('quiz')}>{uiText("切换到做题")}</button>{extraMenuItems&&<><hr/>{extraMenuItems}</>}</MoreMenu>:<MoreMenu label={uiText("更多学习功能")} triggerText={menuTriggerText}>
   {([['quiz','速刷'],['memo','速记'],['wrong','错题本'],['search','搜索题目']] as const).map(([tab,label])=><button key={tab} onClick={()=>leave(()=>update({tab}))}>{uiText(label)}</button>)}
   <button onClick={()=>leave(()=>update({shuffle:!position.shuffle,order:randomOrder(questions),index:0}))}>{position.shuffle?uiText("改为顺序刷题"):uiText("改为乱序刷题")}</button>
   <button disabled={busy||props.pending} onClick={()=>requestConfirmation({title:'重新开始练习？',description:'将开启新一轮练习，当前未提交的答案会被清除。',confirmLabel:'重新开始',cancelLabel:'取消',action:()=>{setDraft({id:'',values:[],revealed:false});void run(async()=>{await props.onRestart();update({index:0,tab:'quiz',wrongOnly:false,wrongRound:[],order:position.shuffle?randomOrder(questions):position.order});});}})}>{uiText("重新开始")}</button>
   {extraMenuItems&&<><hr/>{extraMenuItems}</>}
  </MoreMenu>;
 const chapterPicker=mode==='quiz'&&chapters.length>1&&<label className="learning-chapter-picker"><span className="sr-only">{uiText("章节")}</span><select aria-label={uiText("章节")} value={position.chapter} onChange={e=>leave(()=>update({chapter:e.target.value,index:0}))}><option value="">{uiText("全部章节")}</option>{chapters.map(c=><option key={c} value={c}>{c}</option>)}</select></label>;
 const inlineMenu=props.embedded&&!!props.recallKey&&!toolbar&&!modeToolbar;
 const progressCaption=<span className="practice-progress-count">{uiText("已答 {v0} / {v1} 题",{v0:done.length,v1:list.length})}</span>;
 const directory=props.embedded&&mode==='quiz'&&list.length>0&&<Button ref={directoryTrigger} className="practice-directory-trigger" variant="ghost" aria-haspopup="dialog" aria-label={uiText("题目目录 · {v0} 题", {v0: String(list.length)})} aria-expanded={directoryOpen} onClick={()=>setDirectoryOpen(true)}><ListOrdered aria-hidden="true"/><span className="practice-directory-label">{uiText("题目目录")}</span><small aria-hidden="true">{list.length}</small></Button>;
 const roundProgress=<footer className="study-round-progress" aria-label={uiText("作答进度")}>{progressCaption}<div className="study-progress-meter" role="progressbar" aria-label={uiText("本轮作答进度")} aria-valuemin={0} aria-valuemax={list.length||1} aria-valuenow={done.length}><div data-complete={roundDone} style={{width:`${list.length?done.length/list.length*100:0}%`}}/></div></footer>;
 const modeNavigation=props.recallKey||!props.embedded||directory?<nav className="learning-mode-bar" aria-label={uiText("练习方式")}><div className="learning-mode-row">{props.modeActions&&<div className="learning-mode-utilities">{props.modeActions}</div>}{props.recallKey&&<div className="learning-mode-switch">{([['quiz','做题'],['recall','回忆']] as const).map(([value,label])=><button key={value} type="button" aria-pressed={mode===value} disabled={busy||props.pending||recallPending||!!props.error} onClick={()=>switchMode(value)}>{uiText(label)}</button>)}</div>}{directory}{!modeToolbar&&chapterPicker}{inlineMenu&&<div className="learning-mode-menu">{menu}</div>}</div></nav>:null;
 return <Container className={`legacy-quiz unified-study ${props.embedded?'embedded-study':''}`}>
  {props.embedded&&toolbar?createPortal(menu,toolbar):!inlineMenu&&<div className="legacy-focus-heading">{!props.embedded&&<StudyBackLink><span className="sr-only">{uiText("返回学习记录")}</span></StudyBackLink>}<div className="legacy-title-group" hidden={props.embedded}><h1 className="quiz-title">{props.title}</h1>{props.titleSummary&&<p className="quiz-catalog-summary">{props.titleSummary}</p>}</div>{menu}</div>}
  {modeNavigation&&(props.embedded&&modeToolbar?createPortal(modeNavigation,modeToolbar):modeNavigation)}
  {props.embedded&&modeToolbar&&chapterPicker&&<div className="practice-chapter-row">{chapterPicker}</div>}
  {mode==='recall'&&error&&<p role="alert" className="learning-error">{uiText.error(error)}</p>}
  {props.recallKey&&<div hidden={mode!=='recall'} className="recall-view"><RecallPanel questions={questions} storageKey={props.recallKey} active={mode==='recall'&&props.active!==false} blocked={busy||props.pending} onPending={setRecallPending} sources={props.sources}/></div>}
  <div hidden={mode==='recall'} className={props.embedded?'embedded-study-grid':'quiz-view'}>
  <div className="pt-5">
   {position.tab!=='quiz'&&<nav className="mb-4 flex gap-4" aria-label={uiText("学习视图")}>{([['quiz','速刷'],['memo','速记'],['wrong','错题本'],['search','搜索']] as const).map(([tab,label])=><button key={tab} className={`min-h-11 ${position.tab===tab?'text-pine font-medium':'text-ink-soft'}`} aria-current={position.tab===tab?'page':undefined} onClick={()=>update({tab})}>{uiText(label)}</button>)}</nav>}
   <div className="flex flex-wrap items-center gap-3">{position.wrongOnly&&<button className="min-h-11 text-sm text-bad" onClick={()=>leave(()=>update({wrongOnly:false,index:0}))}>{uiText("只刷错题中 · 退出")}</button>}{position.shuffle&&<span className="text-xs text-ink-soft">{uiText("乱序刷题")}</span>}</div>
   {(props.error||error)&&<div role="alert" className="mt-4 rounded-xl bg-bad-soft p-4 text-bad"><p>{props.error||error}</p>{props.onRetry&&<button className="mt-2 min-h-11 underline" onClick={()=>{setError('');props.onRetry?.();}}>{uiText("重试保存")}</button>}</div>}
   {(busy||props.pending)&&<LoadingState label={props.pending?uiText("作答正在保存，请保留此页…"):uiText("正在处理…")}/>}
   {position.tab==='quiz'&&q?<div className="mt-4"><div key={q.versionId} className="question-surface learning-quiz-card learning-card-transition">
    <AnnotatedQuestion source={props.annotationSource} question={q} onModeChange={annotationMode} header={<p className="practice-question-meta flex gap-1.5 text-xs text-ink-soft"><span>{uiText('第 {v0} 题',{v0:index+1})}</span><span>·</span><span>{uiText(TYPE_LABEL[q.type as QType]??'题目')}</span>{q.chapter&&<><span>·</span><span>{q.chapter}</span></>}</p>}>{q.hasOriginalFigures&&<OriginalFigures key={q.versionId} versionId={q.versionId} onReady={figuresReady}/>} {['fill','short'].includes(q.type)?<h2 className="mt-4 text-lg leading-relaxed font-medium whitespace-pre-wrap"><QuestionText text={q.stem}/></h2>:<StudyQuestion question={q} selected={selected} onChange={change} disabled={disabled||annotating} correctness={record?.correctness}/>}</AnnotatedQuestion>
    {q.originalImageChoice?!record&&<div className="mt-4 flex flex-wrap items-center gap-3"><label className="sr-only" htmlFor="image-choice-answer">{uiText("填写选项字母")}</label><input id="image-choice-answer" value={selected[0]??''} onChange={e=>change([e.target.value.toUpperCase()])} disabled={disabled} maxLength={16} placeholder={uiText("填写选项字母")} className="min-h-11 rounded-xl border border-line px-4 py-3"/><button className="study-button" disabled={disabled||!/^([A-H][\s,、]*){1,8}$/.test(selected[0]??'')} onClick={()=>submit(selected,JSON.stringify([...new Set((selected[0]??'').replace(/[\s,、]/g,'').split(''))].sort())===JSON.stringify([...q.answer].sort()))}>{uiText("核对答案")}</button></div>:q.type==='short'&&props.written&&!record?props.written(q,selected[0]??'',value=>change([value]),(self,feedbackId)=>submit(selected,self,feedbackId),reveal,disabled):['fill','short'].includes(q.type)?<div>{!record&&<><label className="sr-only" htmlFor="study-written-answer">{uiText("你的答案")}</label>{q.type==='fill'?<input id="study-written-answer" disabled={busy||props.pending||revealed} value={selected[0]??''} onChange={e=>change([e.target.value])} placeholder={uiText("先自己答一下（可留空）")} className="mt-4 w-full rounded-xl border border-line bg-paper px-4 py-3"/>:<textarea id="study-written-answer" disabled={busy||props.pending||revealed} rows={3} value={selected[0]??''} onChange={e=>change([e.target.value])} placeholder={uiText("先在心里或这里答一下（可留空）")} className="mt-4 w-full rounded-xl border border-line bg-paper px-4 py-3"/>}{!revealed?<button className="study-button mt-3" onClick={reveal}>{uiText("对答案")}</button>:<div className="mt-3"><p className="rounded-xl bg-ok-soft p-4 text-ok whitespace-pre-wrap">{q.answerOrigin==='ai_solved'?uiText("AI 补充参考答案"):uiText("参考答案")}：{q.answer.join('、')||uiText("未提供")}</p><div className="mt-3 flex gap-3"><button className="study-outline-button" disabled={busy} onClick={()=>submit(selected,true)}>{uiText("我答对了")}</button><button className="study-outline-button" disabled={busy} onClick={()=>submit(selected,false)}>{uiText("答错了，记入错题")}</button></div></div>}</>}</div>:null}
    {q.gradingMode==='self'&&!['fill','short'].includes(q.type)&&!record&&<div className="mt-3"><p role="status">{uiText("参考答案待核对，本题采用自评。")}</p>{!revealed?<button className="study-button" onClick={reveal}>{uiText("查看参考答案")}</button>:<><p className="whitespace-pre-wrap">{uiText("参考答案：")}{q.answer.join('、')}</p><button className="study-outline-button" onClick={()=>submit(selected,true)}>{uiText("自评答对")}</button><button className="study-outline-button" onClick={()=>submit(selected,false)}>{uiText("自评答错")}</button></>}</div>}
    {record&&q.gradingMode==='self'&&<section className="mt-4 space-y-3" aria-label={uiText("作答与参考答案")}>{['fill','short'].includes(q.type)&&<div className="rounded-xl bg-paper p-4"><p className="text-sm text-ink-soft">{uiText("你的作答")}</p><p className="mt-2 whitespace-pre-wrap break-words">{record.selected.join('、')||uiText("未填写")}</p></div>}<div className="rounded-xl bg-ok-soft p-4 text-ok"><p className="text-sm">{q.answerOrigin==='ai_solved'?uiText("AI 补充参考答案"):q.answerOrigin==='source'?uiText("原文参考答案"):uiText("参考答案")}</p><p className="mt-2 whitespace-pre-wrap break-words">{q.answer.join('、')||uiText("未提供")}</p></div></section>}
    {answered&&record&&<div className="mt-4"><p role="status" className={`study-answer-feedback rounded-xl px-4 py-3 text-sm font-medium ${record.correctness==='correct'?'bg-ok-soft text-ok':record.correctness==='incorrect'?'bg-bad-soft text-bad':'bg-warn-soft text-ink-soft'}`}>{q.gradingMode==='self'?uiText("自评：{v0}", {v0: String(record.correctness==='correct'?uiText("答对"):uiText("答错"))}):record.correctness==='correct'?uiText("回答正确"):record.correctness==='incorrect'?q.answer.length?uiText("答错了，正确答案：{v0}", {v0: String(q.answer.join('、'))}):uiText("这题答错了，可查看原文补学。"):record.correctness==='partial'?uiText("部分正确，正确答案：{v0}", {v0: String(q.answer.join('、'))}):uiText("参考答案：{v0}", {v0: String(q.answer.join('、')||uiText("未提供"))})}</p><QuestionExplanation question={q} prefix className="mt-3 rounded-lg bg-paper px-4 py-3 text-sm leading-relaxed text-ink-soft whitespace-pre-wrap"/></div>}
    {props.assist(q,answered||revealed,selected)}
    {props.sources?.(q,answered||revealed)}
   </div>{(list.length>1||q.type==='multiple'&&q.gradingMode!=='self'&&!record||!props.embedded&&props.returnHref)&&<div className="study-action-bar">{list.length>1&&<button disabled={busy||props.pending||index===0} onClick={()=>move(index-1)}>{uiText("上一题")}</button>}{q.type==='multiple'&&q.gradingMode!=='self'&&!record?<button disabled={busy||props.pending||!selected.length} onClick={()=>submit()}>{uiText("确认答案")}</button>:index<list.length-1?<button disabled={busy||props.pending} onClick={()=>move(index+1)}>{uiText("下一题 →")}</button>:!props.embedded&&props.returnHref?<Link className="study-back" href={props.returnHref}>{uiText("返回课堂")}</Link>:null}</div>}</div>:position.tab==='quiz'?<p className="py-16 text-center text-ink-soft">{uiText("还没有可练习的题目")}</p>:<>
    {position.tab==='search'&&<label className="mt-4 block"><span className="sr-only">{uiText("搜索全部题目")}</span><input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder={uiText("搜索题干、选项或章节")} className="w-full rounded-xl border border-line px-4 py-3"/></label>}
    {position.tab==='memo'&&<label className="mt-4 flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={answersOnly} onChange={e=>setAnswersOnly(e.target.checked)}/>{uiText("只看答案")}</label>}
    <p className="mt-3 text-sm text-ink-soft">{uiText("共")}{entries.length} {uiText("题")}{position.tab==='memo'?uiText(" · 题目答案同屏，上下滑着背"):''}</p>
    {entries.slice(0,memoLimit).map((item,i)=><article key={item.versionId} className="mt-4 rounded-xl border border-line p-4"><p className="text-xs text-ink-soft">{i+1} · {uiText(TYPE_LABEL[item.type as QType]??'题目')}{item.chapter?` · ${item.chapter}`:''}</p>{!answersOnly&&<h2 className="mt-2 whitespace-pre-wrap font-medium"><QuestionText text={item.stem}/></h2>}{!answersOnly&&item.hasOriginalFigures&&<OriginalFigures versionId={item.versionId}/>} {position.tab!=='search'&&<><p className="mt-3 text-sm text-ok">{uiText("答案：")}{item.answer.join('、')||uiText("未提供")}</p>{!answersOnly&&<QuestionExplanation question={item} className="mt-2 text-sm text-ink-soft whitespace-pre-wrap"/>}{props.sources?.(item,true)}</>}<button className="mt-2 min-h-11 text-pine" onClick={()=>{setDraft({id:'',values:[],revealed:false});update(position.tab==='search'?{tab:'quiz',chapter:'',wrongOnly:false,index:studyList(questions,{...position,chapter:'',wrongOnly:false}).findIndex(q=>q.versionId===item.versionId)}:{tab:'quiz',index:list.findIndex(q=>q.versionId===item.versionId)});}}>{uiText("查看这道题")}</button></article>)}
    {entries.length>memoLimit&&<button className="study-outline-button mt-4" onClick={()=>setMemoLimit(v=>v+60)}>{uiText("显示更多")}</button>}
    {position.tab==='wrong'&&wrong.length>0&&<button className="study-button mt-4" disabled={busy||props.pending} onClick={()=>restart(wrong.map(q=>q.versionId))}>{uiText("重刷答错的")}{wrong.length} {uiText("题")}</button>}
   </>}
   {position.tab==='quiz'&&roundDone&&<section className="mt-4 rounded-2xl border border-pine/25 bg-pine-soft px-5 py-4" aria-label={uiText("本轮小结")}><h2 className="font-medium text-pine">{position.wrongOnly?uiText("这轮错题刷完了"):position.chapter?uiText("「{v0}」刷完了", {v0: String(position.chapter)}):uiText("整套题刷完了")}</h2><p className="mt-1 text-sm text-ink-soft">{uiText("共")}{list.length} {uiText("题 · 正确率")}{Math.round(correct.length/list.length*100)}{uiText("% · 答错")}{wrong.length} {uiText("题")}</p><div className="mt-3 flex flex-wrap gap-3">{wrong.length>0&&<button className="study-button" disabled={busy||props.pending} onClick={()=>restart(wrong.map(q=>q.versionId))}>{uiText("再练错题 ·")}{wrong.length}</button>}{position.chapter&&nextChapter&&<button className={wrong.length?"study-outline-button":"study-button"} onClick={()=>update({chapter:nextChapter,index:0})}>{uiText("下一章")}</button>}</div>{props.completed&&<NextLearningStep exclude={props.continuityTarget} secondary={wrong.length>0||!!nextChapter}/>}</section>}
   {position.tab==='quiz'&&roundProgress}
  </div>
 </div>
  <Dialog open={directoryOpen} onOpenChange={setDirectoryOpen}><DialogContent className="practice-directory-dialog" onCloseAutoFocus={event=>{event.preventDefault();directoryTrigger.current?.focus();}}><DialogHeader><DialogTitle>{uiText("题目目录")}<span>{list.length} {uiText("题")}</span></DialogTitle><DialogDescription className="sr-only">{uiText("选择题目后继续当前练习。")}</DialogDescription></DialogHeader><ol className="practice-question-directory">{list.map((item,i)=><li key={item.versionId}><button aria-current={i===index?'step':undefined} onClick={()=>{setDirectoryOpen(false);move(i,directoryTrigger.current);}}><span>{i+1}</span><span>{item.stem}</span>{answers[item.versionId]?.correctness&&<small className="practice-directory-result">{answers[item.versionId].correctness==='correct'?uiText("答对"):answers[item.versionId].correctness==='incorrect'?uiText("答错"):uiText("已答")}</small>}</button></li>)}</ol></DialogContent></Dialog>
  {confirmation&&<dialog ref={dialog} style={{margin:'auto',width:'min(448px, calc(100% - 32px))',maxHeight:'calc(100dvh - 32px)',overflowY:'auto'}} role="dialog" aria-modal="true" aria-labelledby={dialogTitle} aria-describedby={dialogDescription} onCancel={event=>{event.preventDefault();closeConfirmation();}} className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-line bg-card p-6 text-ink shadow-xl backdrop:bg-black/35">
   <h2 id={dialogTitle} className="text-lg font-semibold">{uiText(confirmation.title)}</h2>
   <p id={dialogDescription} className="mt-3 text-sm leading-relaxed text-ink-soft">{uiText(confirmation.description)}</p>
   <div className="mt-6 flex flex-wrap justify-end gap-3"><button autoFocus className="study-outline-button" onClick={()=>closeConfirmation()}>{uiText(confirmation.cancelLabel)}</button><button className="study-button" disabled={busy||props.pending} onClick={()=>closeConfirmation(true)}>{uiText(confirmation.confirmLabel)}</button></div>
  </dialog>}
 </Container>;
}
