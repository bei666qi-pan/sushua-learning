'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {readCheckpoint,saveCheckpoint} from '@/features/continuity/client';
import type {LearningTarget} from '@/features/continuity/model';
import {ShortAnswerPractice} from './short-answer-practice';
import {appendPublishedQuestions,selectInitialRoundQuestions} from './append-published-questions';
import {preparationRequest} from '../learning/client';
import {observePreparation} from '../learning/preparation-observer';
import type {PreparationView} from '../learning/preparation';
import {trackLearningEvent} from '../analytics/tracker';
import React,{useContext,useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {MoreMenu} from '@/components/study/primitives';
import {LearningToolbarContext} from '@/features/learning/learning-toolbar';
import {v7 as uuidv7} from 'uuid';
import {createAttemptSession} from './attempt-session';
import {loadAttemptHistory,historyFromCreatedAttempt,type SavedResponse} from './attempt-history-client';
import {openPracticeLease} from './practice-lease';
import {loadPracticeVersion} from './practice-version-client';
import {SourceDisclosure} from './practice-sources';
import {QuestionAssistant} from '../tutoring/question-assistant';
import {useStudyLibrary,useRememberStudy} from '../workspace/use-study-library';
import {StudyBackLink} from '@/components/study/app-shell';
import {StudyLoading} from '@/components/study/study-loading';
import {LoadingState} from '@/components/ui/loading-state';
import dynamic from 'next/dynamic';
const PracticeEmptyGeneration=dynamic(()=>import('./practice-empty-generation').then(module=>module.PracticeEmptyGeneration),{loading:()=> <LoadingState label="正在读取资料状态…"/>});
import {StudyView,StudyQuestion} from './study-view';
import {initialPosition,loadAllQuestions,localGrade,materialQuestion,type StudyPosition,type StudyQuestionData,type StudyAnswer} from './study-model';
type Session=ReturnType<typeof createAttemptSession>;
const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
async function json(url:string,init?:RequestInit):Promise<Record<string,unknown>>{const timeout=AbortSignal.timeout(15000);const res=await fetch(url,{credentials:'same-origin',cache:'no-store',...init,signal:init?.signal?AbortSignal.any([init.signal,timeout]):timeout});const body=await res.json();if(!res.ok||!record(body)||!record(body.data))throw Object.assign(Error(record(body)&&record(body.error)&&typeof body.error.message==='string'?body.error.message:'请求失败，请重试。'),{status:res.status});return body;}
export function PracticePanel({taskSessionKey,expectedLearnerId,preparation,onQuestionCount,onCompletedChange,active=true,embedded=false,documentVersionId,documentVersionIds,workspaceId,attemptId,questionVersionId,entryContext,tutoringEnabled=false,uploadsEnabled=false,modeActions,menuItems,returnHref,classroomId}:{taskSessionKey?:string;expectedLearnerId?:string;preparation?:PreparationView;onQuestionCount?:(count:number,excludedCount?:number)=>void;onCompletedChange?:(completed:boolean)=>void;active?:boolean;embedded?:boolean;autoStart?:boolean;documentVersionId?:string;documentVersionIds?:string[];workspaceId:string;attemptId?:string;questionVersionId?:string;entryContext?:'review';errorReflectionEnabled?:boolean;tutoringEnabled?:boolean;uploadsEnabled?:boolean;modeActions?:React.ReactNode;menuItems?:(navigate:(action:()=>void)=>void)=>React.ReactNode;returnHref?:string;classroomId?:string}){
 const uiText = useUiText();

 const toolbar=useContext(LearningToolbarContext);
 const {items:workspaces}=useStudyLibrary(true);
 const [questions,setQuestions]=useState<StudyQuestionData[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[reload,setReload]=useState(0);
 const [position,setPosition]=useState<StudyPosition>(initialPosition),[answers,setAnswers]=useState<Record<string,StudyAnswer>>({}),[snapshot,setSnapshot]=useState<ReturnType<Session['snapshot']>>();
 const [sourceRequest,setSourceRequest]=useState<{versionId:string;sequence:number}>();
 const session=useRef<Session|null>(null),learner=useRef<string|null>(null),activeAttempt=useRef<string|null>(null),saved=useRef<SavedResponse[]>([]),release=useRef<(()=>void)|null>(null),hints=useRef<Record<string,number>>({}),createKey=useRef<string|null>(null),alive=useRef(false),lock=useRef(false),started=useRef(performance.now()),completionFailed=useRef(false);
 const excludedQuestionIds=useRef<Set<string>>(new Set());
 const preparationSnapshot=useRef<PreparationView|undefined>(undefined),preparationMissing=useRef(false);
 const preparationScope=useRef(`${workspaceId}:${documentVersionId}`);
 if(preparationScope.current!==`${workspaceId}:${documentVersionId}`){preparationScope.current=`${workspaceId}:${documentVersionId}`;preparationSnapshot.current=undefined;preparationMissing.current=false;}
 if(preparation?.workspaceId===workspaceId&&preparation.documentVersionId===documentVersionId)preparationSnapshot.current=preparation;
 const title=questionVersionId?uiText(entryContext==='review'?'题目练习':'错题再练'):workspaces.find(w=>w.id===workspaceId)?.title??uiText('资料练习');
 useRememberStudy(snapshot&&activeAttempt.current?{kind:'practice',id:workspaceId,title,classroomId,attemptId:activeAttempt.current,versionId:questionVersionId}:null,learner.current);
 const continuityTarget=():LearningTarget=>({kind:'practice',workspaceId,attemptId:activeAttempt.current!,...(questionVersionId?{questionVersionId}:{}),...(documentVersionId?{documentVersionId}:{}),...(classroomId?{classroomId}:{})});
 const roundRef=useRef<StudyQuestionData[]>([]);roundRef.current=questions;
 const restoredRound=useRef<string[]|undefined>(undefined);
 const viewKey=()=>`sushua:material-view:${learner.current}:${workspaceId}:${activeAttempt.current}`;
 function updatePosition(value:StudyPosition){if(learner.current&&activeAttempt.current)void saveCheckpoint(learner.current,continuityTarget(),{position:value,round:roundRef.current.map(q=>q.versionId)}).catch(()=>{});setPosition(value);setSourceRequest(undefined);started.current=performance.now();try{localStorage.setItem(viewKey(),JSON.stringify(value));}catch{}}
 function renderState(){if(!alive.current)return;setSnapshot(session.current?.snapshot());const next:Record<string,StudyAnswer>={};for(const row of saved.current){next[row.question_version_id]={selected:row.response,correctness:row.grading?.correctness,hintsUsed:row.hints_used};}setAnswers(next);}
 async function openAttempt(id:string,signal?:AbortSignal,createdHistory?:ReturnType<typeof historyFromCreatedAttempt>){
  const history=createdHistory??await loadAttemptHistory({attemptId:id,workspaceId,signal,read:json});signal?.throwIfAborted();
  if(!navigator.locks)throw Error('当前浏览器不支持安全的多窗口协调，请使用新版浏览器。');
  session.current?.dispose();release.current?.();session.current=null;release.current=null;
  learner.current=history.learnerId;saved.current=history.responses;
  const lease=await openPracticeLease({locks:navigator.locks,name:`sushua:practice:${id}`,signal,initialize:()=>createAttemptSession({scope:{learnerId:history.learnerId,workspaceId,attemptId:id},storage:localStorage,initialStatus:history.status,currentLearnerId:()=>learner.current,transport:async(url,init)=>{const check=await json(`/api/v1/attempts/${id}?workspace_id=${workspaceId}&limit=1`,{signal:init.signal});if(!record(check.meta)||check.meta.learner_id!==learner.current)throw Error('学习身份已变化，请刷新页面。');return fetch(url,init);}})});
  if(signal?.aborted||!alive.current){lease.value.dispose();lease.release();return;}
  session.current=lease.value;release.current=lease.release;activeAttempt.current=id;
  saved.current.push(...session.current.snapshot().entries.flatMap(entry=>entry.responses));
  try{localStorage.setItem(`sushua:active-practice:${history.learnerId}:${workspaceId}:${taskSessionKey??questionVersionId??documentVersionId??'all'}`,id);const old=JSON.parse(localStorage.getItem(viewKey())??'null');setPosition(old&&Number.isSafeInteger(old.index)&&Array.isArray(old.order)?{...initialPosition,...old}:initialPosition);}catch{setPosition(initialPosition);}
  const checkpoint=await readCheckpoint(history.learnerId,continuityTarget());if(signal?.aborted||!alive.current)return;restoredRound.current=checkpoint?.cursor.round;if(checkpoint?.cursor.position)setPosition(checkpoint.cursor.position);
  const url=new URL(window.location.href);url.searchParams.set('attempt',id);window.history.replaceState(null,'',url);renderState();
 }
 async function create(signal?:AbortSignal){createKey.current??=uuidv7();const result=await json('/api/v1/attempts',{method:'POST',signal,headers:{'content-type':'application/json','idempotency-key':createKey.current},body:JSON.stringify({workspace_id:workspaceId,mode:'practice',client_key:createKey.current})});const id=(result.data as Record<string,unknown>).id;if(!uuid(id))throw Error('未能确认练习，请重试。');signal?.throwIfAborted();await openAttempt(id,signal,historyFromCreatedAttempt(result,{workspaceId,attemptId:id,clientKey:createKey.current}));}
 useEffect(()=>{
  alive.current=true;const abort=new AbortController();setLoading(true);setError('');
  async function load(){
   try{
    let currentLearner:string|undefined=expectedLearnerId;
    const preparationRead=documentVersionId&&!questionVersionId?(preparationSnapshot.current?Promise.resolve(preparationSnapshot.current):preparationRequest(workspaceId,documentVersionId,undefined,abort.signal).catch(error=>{if(!abort.signal.aborted&&(error as {status?:number}).status===404)preparationMissing.current=true;return undefined;})):Promise.resolve(undefined);
    const raw=questionVersionId?[await loadPracticeVersion({workspaceId,versionId:questionVersionId,signal:abort.signal,read:json})]:await loadAllQuestions(async cursor=>{const body=await json(`/api/v1/workspaces/${workspaceId}/questions?limit=100${documentVersionId?`&document=${encodeURIComponent(documentVersionId)}`:''}${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`,{signal:abort.signal});const data=body.data as Record<string,unknown>;if(!Array.isArray(data.items))throw Error('题目列表不完整。');if(record(body.meta)&&typeof body.meta.learner_id==='string')currentLearner=body.meta.learner_id;return {items:data.items,nextCursor:record(body.meta)&&typeof body.meta.next_cursor==='string'?body.meta.next_cursor:undefined};},abort.signal);
    abort.signal.throwIfAborted();const prepForLoad=await preparationRead;abort.signal.throwIfAborted();if(prepForLoad)preparationSnapshot.current=prepForLoad;let ready=raw.map(materialQuestion).filter((q):q is StudyQuestionData=>q!==null);
    if(prepForLoad?.questionVersionIds.length){const byId=new Map(ready.map(q=>[q.versionId,q]));ready=prepForLoad.questionVersionIds.flatMap(id=>byId.has(id)?[byId.get(id)!]:[]);}
    const allReady=ready;
    if(new URL(window.location.href).searchParams.get('fresh')==='1'&&new URL(window.location.href).searchParams.get('newOnly')==='1'&&documentVersionId){const prep=prepForLoad??await preparationRequest(workspaceId,documentVersionId,undefined,abort.signal);ready=selectInitialRoundQuestions(ready,prep.roundQuestionVersionIds??[],window.location.search);}
    excludedQuestionIds.current=new Set(allReady.filter(q=>!ready.includes(q)).map(q=>q.id));
    setQuestions(ready);
    if(!ready.length)return;
    let resume=attemptId;try{if(!resume&&currentLearner){const id=localStorage.getItem(`sushua:active-practice:${currentLearner}:${workspaceId}:${taskSessionKey??questionVersionId??documentVersionId??'all'}`);if(uuid(id))resume=id;}}catch{}
    if(new URL(window.location.href).searchParams.get('fresh')==='1')resume=undefined;
    if(resume)await openAttempt(resume,abort.signal);else await create(abort.signal);
    const frozenKey=`sushua:practice-set:${learner.current}:${workspaceId}:${documentVersionId??'all'}:${activeAttempt.current}`;
    try{const excluded=JSON.parse(localStorage.getItem(frozenKey+':excluded')??'null');if(Array.isArray(excluded)&&excluded.every(uuid))excludedQuestionIds.current=new Set(excluded);else localStorage.setItem(frozenKey+':excluded',JSON.stringify([...excludedQuestionIds.current]));}catch{}
    let frozen:string[]|undefined;try{const old=JSON.parse(localStorage.getItem(frozenKey)??'null');if(Array.isArray(old)&&old.length&&old.every(uuid))frozen=old;}catch{}
    if(restoredRound.current?.length)frozen=restoredRound.current;
    if(frozen){const selected=await Promise.all(frozen.map(async id=>ready.find(q=>q.versionId===id)??materialQuestion(await loadPracticeVersion({workspaceId,versionId:id,signal:abort.signal,read:json}))));abort.signal.throwIfAborted();setQuestions(selected.filter((q):q is StudyQuestionData=>!!q));}
    else try{localStorage.setItem(frozenKey,JSON.stringify(ready.map(q=>q.versionId)));}catch{}
    trackLearningEvent('continuation_learning_started',activeAttempt.current??workspaceId);
    if(learner.current&&activeAttempt.current)void saveCheckpoint(learner.current,continuityTarget(),{round:frozen??ready.map(q=>q.versionId)},session.current?.snapshot().status==='completed'?'complete':'active').catch(()=>{});
    const url=new URL(window.location.href);url.searchParams.delete('fresh');url.searchParams.delete('newOnly');window.history.replaceState(null,'',url);
   }catch(e){if(!abort.signal.aborted)setError(message(e));}finally{if(!abort.signal.aborted)setLoading(false);}
  }
  void load();return()=>{alive.current=false;abort.abort();session.current?.dispose();session.current=null;release.current?.();release.current=null;};
  // Route scope is remounted by its page. Retry keeps its idempotent creation key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 },[workspaceId,attemptId,questionVersionId,documentVersionId,taskSessionKey,expectedLearnerId,reload]);
 useEffect(()=>{onCompletedChange?.(snapshot?.status==='completed');},[snapshot?.status,onCompletedChange]);
 const observedDocumentsKey=JSON.stringify(documentVersionId?[documentVersionId]:documentVersionIds??[]);
 const hasSnapshot=!!snapshot;
 const publicationReady=hasSnapshot&&snapshot.status!=='completed';
 const publishedRef=useRef(questions);
 const firstPublicationRevision=useRef<string|undefined>(undefined);
 useEffect(()=>{publishedRef.current=questions;},[questions]);
 useEffect(()=>{
  const documentIds=JSON.parse(observedDocumentsKey) as string[];
  if(loading||!documentIds.length||questionVersionId||(hasSnapshot&&!publicationReady))return;
  const controller=new AbortController();let running=false;const pending=new Map<string,PreparationView>(),lastRevisions=new Map<string,string>(),retryTimers=new Set<ReturnType<typeof setTimeout>>();
  async function append(prep:PreparationView){
   if(documentVersionId)preparationSnapshot.current=prep;
   const scope=prep.documentVersionId;
   const revision=prep.resultRevision??prep.questionVersionIds.join(',');
   if(revision===lastRevisions.get(scope))return;
   if(!hasSnapshot){if(prep.questionVersionIds.length&&firstPublicationRevision.current!==revision){firstPublicationRevision.current=revision;setReload(n=>n+1);}return;}
   if(running){pending.set(scope,prep);return;}
   running=true;
   try{
    const present=new Set(publishedRef.current.map(q=>q.versionId));
    const added=await Promise.all(prep.questionVersionIds.filter(id=>!present.has(id)).map(async id=>materialQuestion(await loadPracticeVersion({workspaceId,versionId:id,signal:controller.signal,read:json}))));
    if(controller.signal.aborted)return;
    const next=appendPublishedQuestions(publishedRef.current,added.filter((q):q is StudyQuestionData=>q!==null),excludedQuestionIds.current);
    lastRevisions.set(scope,revision);
    if(next!==publishedRef.current){publishedRef.current=next;setQuestions(next);setPosition(old=>({...old,order:old.order.length?[...old.order,...next.filter(q=>!old.order.includes(q.versionId)).map(q=>q.versionId)]:old.order}));
     try{localStorage.setItem(`sushua:practice-set:${learner.current}:${workspaceId}:${documentVersionId??'all'}:${activeAttempt.current}`,JSON.stringify(next.map(q=>q.versionId)));}catch{}
    }
   }catch{if(!controller.signal.aborted){const timer=setTimeout(()=>{retryTimers.delete(timer);void append(prep);},1000);retryTimers.add(timer);}}
   finally{running=false;if(pending.size&&!controller.signal.aborted){const [id,next]=pending.entries().next().value!;pending.delete(id);void append(next);}}
  }
  const subscriptions=documentIds.map(id=>observePreparation(workspaceId,id,prep=>void append(prep),()=>{}));
  return()=>{controller.abort();for(const timer of retryTimers)clearTimeout(timer);for(const unsubscribe of subscriptions)unsubscribe();};
 },[loading,documentVersionId,observedDocumentsKey,questionVersionId,workspaceId,publicationReady,hasSnapshot]);
 useEffect(()=>{if(!loading)onQuestionCount?.(questions.length,excludedQuestionIds.current.size);},[loading,questions.length,onQuestionCount]);
 useEffect(()=>{if(!active||loading||!hasSnapshot||!questions.length)return;let second=0;const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{if(performance.getEntriesByName('sushua:questions-interactive').length>=256)performance.clearMarks('sushua:questions-interactive');performance.mark('sushua:questions-interactive',{detail:{traceId:documentVersionId,readyCount:questions.length,at:Date.now()}});});});return()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);};},[active,loading,questions.length,documentVersionId,hasSnapshot]);

 useEffect(()=>{if(!snapshot?.pending&&!snapshot?.blocked)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[snapshot?.pending,snapshot?.blocked]);
 async function action(run:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setError('');try{await run();}catch(e){setError(message(e));throw e;}finally{renderState();setBusy(false);lock.current=false;}}
 async function sync(){if(!session.current||!activeAttempt.current)return;for(const entry of session.current.snapshot().entries)if(entry.state==='blocked')session.current.retry(entry.key);await session.current.sync();if(session.current.snapshot().entries.length)throw Error('作答尚未同步，请重试保存。');const history=await loadAttemptHistory({workspaceId,attemptId:activeAttempt.current,read:json});if(history.learnerId!==learner.current)throw Error('学习身份已变化，请刷新页面。');saved.current=history.responses;renderState();}
 async function submit(q:StudyQuestionData,values:string[],self?:boolean,feedbackId?:string){await action(async()=>{if(!session.current||snapshot?.status!=='active')throw Error('练习尚未就绪，请重试。');const row={id:uuidv7(),question_version_id:q.versionId,sequence:1+Math.max(0,...saved.current.filter(r=>r.question_version_id===q.versionId).map(r=>r.sequence)),response:values,...(self===undefined?{}:{self_evaluation:self}),...(feedbackId?{feedback_id:feedbackId}:{}),duration_ms:Math.max(0,Math.round(performance.now()-started.current)),hints_used:hints.current[q.versionId]??0};session.current.record({key:uuidv7(),responses:[row]});const grade=localGrade(q,values,self);saved.current.push({...row,grading:{correctness:grade.correctness??'ungraded',score:grade.correctness==='correct'?1:0,maxScore:1}});renderState();await sync();trackLearningEvent('answer_saved',row.id);});}
 async function complete(){await action(async()=>{try{await session.current?.complete();if(learner.current&&activeAttempt.current)void saveCheckpoint(learner.current,continuityTarget(),{position,round:questions.map(q=>q.versionId)},'complete').catch(()=>{});completionFailed.current=false;}catch(e){completionFailed.current=true;throw e;}});}
 async function restart(){await action(async()=>{if(session.current?.snapshot().status==='active'&&saved.current.length)await session.current.complete();createKey.current=null;hints.current={};completionFailed.current=false;await create();});}
 const pending=busy||!!snapshot?.pending||!!snapshot?.blocked;
 const fallbackMenu=menuItems&&(loading||!snapshot)&&<MoreMenu label={uiText("更多学习功能")}>{menuItems(action=>{if(!pending)action();})}</MoreMenu>;
 const entryMenu=fallbackMenu&&(toolbar?createPortal(fallbackMenu,toolbar):<div className="flex justify-end">{fallbackMenu}</div>);
 if(loading)return <>{entryMenu}{embedded?<div className="practice-entry-region"><div className="practice-entry"><LoadingState label={uiText("正在打开练习…")} skeleton/></div></div>:<StudyLoading/>}</>;
 if(!snapshot)return <section className="legacy-quiz">{entryMenu}{!embedded&&<div className="legacy-focus-heading"><StudyBackLink><span className="sr-only">{uiText("返回学习记录")}</span></StudyBackLink><h1 className="quiz-title">{title}</h1></div>}{error?<div role="alert" className="mt-6"><p>{uiText.error(error)}</p><button className="study-outline-button mt-3" onClick={()=>setReload(n=>n+1)}>{uiText("重试进入练习")}</button></div>:<PracticeEmptyGeneration workspaceId={workspaceId} uploadsEnabled={uploadsEnabled} documentIds={documentVersionId?[documentVersionId]:documentVersionIds??[]} preparation={preparationSnapshot.current??preparation} missingDocumentIds={preparationMissing.current&&documentVersionId?[documentVersionId]:[]}/>}</section>;
 return <StudyView continuityTarget={continuityTarget()} returnHref={returnHref} annotationSource={{kind:'workspace',workspaceId}} recallKey={learner.current?`${learner.current}:workspace:${workspaceId}:${questionVersionId??documentVersionId??'all'}`:undefined} active={active} embedded={embedded} draftKey={activeAttempt.current?`sushua:practice-draft:${learner.current}:${activeAttempt.current}`:undefined} title={title} questions={questions} answers={answers} position={position} onPosition={updatePosition} written={(q,value,onChange,onConfirm,onReveal,disabled)=>learner.current&&activeAttempt.current?<ShortAnswerPractice key={activeAttempt.current+q.versionId} workspaceId={workspaceId} attemptId={activeAttempt.current} learnerId={learner.current} questionVersionId={q.versionId} value={value} onChange={onChange} onConfirm={onConfirm} onReveal={onReveal} referenceAnswer={q.answer} disabled={disabled}/>:null} onSubmit={submit} onRestart={restart} onComplete={complete} completed={snapshot.status==='completed'} pending={pending} error={uiText.error(error)} modeActions={modeActions} menuItems={menuItems} onRetry={()=>void (completionFailed.current?complete():action(sync)).catch(()=>{})} assist={(q,answered)=>tutoringEnabled&&learner.current&&activeAttempt.current?<QuestionAssistant workspaceId={workspaceId} key={`${activeAttempt.current}:${q.versionId}`} learnerId={learner.current} attemptId={activeAttempt.current} questionVersionId={q.versionId} answered={answered} pending={pending} onHintCount={count=>{hints.current[q.versionId]=count;}} userChoice={answers[q.versionId]?.correctness==='incorrect'?answers[q.versionId].selected:undefined} onViewSource={()=>setSourceRequest(current=>({versionId:q.versionId,sequence:(current?.sequence??0)+1}))}/>:null} sources={(q,answered)=><div key={q.versionId}><SourceDisclosure versionId={q.versionId} openRequest={sourceRequest?.versionId===q.versionId?sourceRequest.sequence:0}/>{answered&&documentVersionId&&<a className="study-text-link min-h-11 inline-flex items-center" href={`/question-management/${workspaceId}?document=${documentVersionId}&selected=${q.id}&returnTo=${encodeURIComponent(typeof window!=='undefined'?window.location.pathname+window.location.search:`/learn/${workspaceId}`)}`}>{uiText("编辑这道题")}</a>}</div>}/>;
}
function message(e:unknown){const code=e instanceof Error?e.message:'';return ({practice_already_open:'练习已在其他标签页打开，请先关闭该页面。',answers_not_synced:'还有作答未同步，请先保存。',learner_changed:'学习身份已变化，请刷新页面。',attempt_has_no_responses:'请先完成至少一道题。',invalid_completion_acknowledgement:'未能确认本轮完成，作答已保留，请重试。'} as Record<string,string>)[code]??(/[\u4e00-\u9fff]/.test(code)?code:'操作未完成，作答已保留，请重试。');}
// Compatibility for callers that consume the original question parser/view.
export function parsePracticeQuestion(value:unknown){const q=materialQuestion(value);if(!q)return null;return {...q,type:({single:'single_choice',multiple:'multiple_choice',judge:'true_false'} as Record<string,string>)[q.type],options:q.type==='judge'?[{value:'对',label:'正确'},{value:'错',label:'错误'}]:q.options};}
export function PracticeQuestion(props:{question:{id:string;versionId:string;type:string;stem:string;options:{value:string;label:string}[]};selected:string[];disabled:boolean;onChange(value:string[]):void;correctness?:string}){return <StudyQuestion {...props} question={{...props.question,type:({single_choice:'single',multiple_choice:'multiple',true_false:'judge'} as Record<string,string>)[props.question.type]??props.question.type,answer:[]}}/>;}
export function PracticeStart({hasQuestions,recovering,busy,onStart}:{hasQuestions:boolean;recovering:boolean;busy:boolean;onStart():void}){
 const uiText = useUiText();
return hasQuestions||recovering?<button className="study-button" disabled={busy} onClick={onStart}>{recovering?uiText("重试恢复练习"):uiText("开始练习")}</button>:null;}
