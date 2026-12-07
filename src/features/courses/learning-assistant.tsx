'use client';
import {useUiText} from '@/i18n/text';

import {readSiteAiStatus} from '@/features/ai/site-consent-browser';
import dynamic from 'next/dynamic';
import type {NoteOptimizationTarget} from './note-optimization-contract';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {TeacherFace} from '@/features/tutoring/teacher-face';
import type {AssistantStartRequest,CourseAssistantComposer} from './assistant';
import {Collapsible} from 'radix-ui';
import {ChevronUp} from 'lucide-react';
import {LoadingState} from '@/components/ui/loading-state';
import {courseRequest} from './client';
import type {CourseDetail,CourseSource} from './model';

const CourseAssistant=dynamic(()=>import('./assistant').then(module=>module.CourseAssistant),{loading:()=> <LoadingState label="正在打开对话…"/>});
const TeacherChat=dynamic(()=>import('@/features/tutoring/teacher-chat').then(module=>module.TeacherChat));
const NoteOptimizationPanel=dynamic(()=>import('./note-optimization-panel').then(module=>module.NoteOptimizationPanel),{loading:()=> <LoadingState label="正在打开优化…"/>});

export {openLearningAssistant} from './assistant-events';
import type {AssistantOpenDetail,LearningAssistantScope} from './assistant-events';
type LearningAssistantProps={
 open:boolean;
 onOpenChange:(open:boolean)=>void;
 scope?:LearningAssistantScope;
 initialQuestion?:string;
 learnerId?:string;
 contextContent?:React.ReactNode;
 optimization?:NoteOptimizationTarget;
 returnFocusRef?:React.RefObject<HTMLElement|null>;
 course?:CourseDetail;
 onCourseRefresh?:()=>Promise<void>;
 startRequest?:AssistantStartRequest;
 onWorkingChange?:(working:boolean)=>void;
 panelRef?:React.RefObject<HTMLDivElement|null>;
 presentation?:'dialog'|'inline';
 composer?:CourseAssistantComposer;
 id?:string;
};
export function LearningAssistant({
 open,onOpenChange,scope,initialQuestion='',learnerId,contextContent,optimization,
 returnFocusRef,course,onCourseRefresh,startRequest,onWorkingChange,panelRef,
 presentation='dialog',composer,id,
}:LearningAssistantProps){
 const uiText = useUiText();

 const [resolvedLearner,setResolvedLearner]=useState(learnerId),[identityError,setIdentityError]=useState(false),[identityAttempt,setIdentityAttempt]=useState(0);
 useEffect(()=>{if(learnerId){setResolvedLearner(learnerId);return;}if(!open||scope)return;let alive=true;setIdentityError(false);void readSiteAiStatus().then(s=>{if(alive)setResolvedLearner(s.learnerId);}).catch(()=>{if(alive)setIdentityError(true);});return()=>{alive=false;};},[learnerId,identityAttempt,open,scope]);
 const ownPanel=useRef<HTMLDivElement>(null),panel=panelRef??ownPanel;
 const selection=scope?.context.kind==='selection'?scope.context.quote:scope?.context.kind==='classroom'?scope.context.selection?.quote:undefined;
 const scopeIdentity=scope?scope.workspaceId+JSON.stringify(scope.context):'general';
 const [source,setSource]=useState<CourseSource>(),[compact,setCompact]=useState(()=>typeof matchMedia==='function'?matchMedia('(max-width:1199px)').matches:true);
 useEffect(()=>{const media=matchMedia('(max-width:1199px)');const update=()=>setCompact(media.matches);update();media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
 useEffect(()=>{setSource(undefined);},[scopeIdentity]);
 const content=<>
  {!optimization&&<div className="learning-assistant-heading"><TeacherFace size={28} alt=""/><strong>{selection?uiText("解释选段"):uiText("小团子")}</strong>{presentation==='inline'&&<Button variant="ghost" size="sm" onClick={()=>onOpenChange(false)}>{uiText("收起")}<ChevronUp/></Button>}</div>}
  {selection&&!optimization&&<blockquote className="assistant-selection-context" aria-label={uiText("所选内容")}>{selection}</blockquote>}
  {!scope&&!optimization&&<div>{resolvedLearner?<TeacherChat key={resolvedLearner} home active={open} initialQuestion={initialQuestion} learnerId={resolvedLearner}/>:<p role="status">{identityError?<>{uiText("暂时无法打开助手。")}<Button variant="ghost" onClick={()=>setIdentityAttempt(n=>n+1)}>{uiText("重试")}</Button></>:uiText("正在打开助手…")}</p>}</div>}
  {scope&&optimization&&<NoteOptimizationPanel workspaceId={scope.workspaceId} target={optimization} onSource={setSource} onClose={()=>onOpenChange(false)}/>}
  {scope&&!optimization&&(contextContent??<ScopedAssistant key={`${learnerId??course?.learnerId??''}:${scope.workspaceId}:${JSON.stringify(scope.context)}`} scope={scope} learnerId={learnerId} course={course} composer={composer} onWorkingChange={onWorkingChange} onCourseRefresh={onCourseRefresh} startRequest={startRequest} initialQuestion={initialQuestion} onClose={()=>onOpenChange(false)} onSource={setSource}/>)}
 </>;
 return <>{presentation==='inline'?<Collapsible.Root open={open} onOpenChange={onOpenChange} className="learning-assistant-inline">
  <Collapsible.Content forceMount id={id} ref={panel} tabIndex={-1} role="region" aria-label={uiText("课程答疑记录")} aria-hidden={!open} inert={!open} className="learning-assistant-inline-content">
   <div className="learning-assistant-inline-clip"><div className="learning-assistant-inline-body">{content}</div></div>
  </Collapsible.Content>
 </Collapsible.Root>:<Dialog open={open} onOpenChange={onOpenChange} modal={!!optimization||compact}><DialogContent className={`learning-assistant-dialog${optimization?' note-optimization-dialog':''}`} ref={panel} showCloseButton onOpenAutoFocus={event=>{if(!optimization){event.preventDefault();panel.current?.focus({preventScroll:true});}}} onCloseAutoFocus={event=>{if(returnFocusRef?.current?.isConnected){event.preventDefault();returnFocusRef.current.focus({preventScroll:true});}}} onInteractOutside={e=>{if(!compact&&!optimization)e.preventDefault();}}>
  <DialogTitle className="sr-only">{selection?uiText("解释选段"):uiText("AI 助手")}</DialogTitle><DialogDescription className="sr-only">{uiText("提问、理解知识，或结合课堂资料学习。")}</DialogDescription>
  {content}
 </DialogContent></Dialog>}
 <Dialog open={!!source} onOpenChange={v=>{if(!v)setSource(undefined);}}><DialogContent><DialogTitle>{source?.title??uiText("来源")}</DialogTitle><DialogDescription>{source?.startMs!=null?uiText("录音 {v0}:{v1}", {v0: String(Math.floor(source.startMs/60000)),v1: String(String(Math.floor(source.startMs/1000)%60).padStart(2,'0'))}):uiText("第 {v0} 页", {v0: String(source?.page??0)})}</DialogDescription><p className="learning-source-quote">{source?.text}</p>{source?.classroomId?<audio controls src={`/api/v1/classrooms/${source.classroomId}/recording#t=${(source.startMs??0)/1000}`} aria-label={uiText("回听对应课堂")}/>:source&&<a href={`/learn/${source.workspaceId??scope?.workspaceId}?document=${source.documentVersionId}&view=source`}>{uiText("查看完整原文")}</a>}</DialogContent></Dialog></>;
}
function ScopedAssistant({scope,learnerId,course:provided,onCourseRefresh,startRequest,initialQuestion,onClose,onSource,onWorkingChange,composer}:{composer?:CourseAssistantComposer;onWorkingChange?:(working:boolean)=>void;scope:LearningAssistantScope;learnerId?:string;course?:CourseDetail;onCourseRefresh?:()=>Promise<void>;startRequest?:AssistantStartRequest;initialQuestion:string;onClose:()=>void;onSource:(s:CourseSource)=>void}){
 const uiText = useUiText();

 const verified=provided?.id===scope.workspaceId&&(!learnerId||provided.learnerId===learnerId)?provided:undefined;
 const [loaded,setLoaded]=useState<CourseDetail>(),[error,setError]=useState('');
 const request=useRef<AbortController|null>(null),alive=useRef(true);
 const course=verified??(loaded?.id===scope.workspaceId&&(!learnerId||loaded.learnerId===learnerId)?loaded:undefined);
 const key=scope.context.kind==='classroom'?'classroom:'+scope.context.classroomId:scope.context.kind==='selection'?'note:'+scope.context.noteId:'course';
 const load=useCallback(async()=>{
  if(verified&&onCourseRefresh){await onCourseRefresh();return;}
  if(request.current)return;
  const controller=new AbortController();request.current=controller;
  try{const value=await courseRequest<CourseDetail>(scope.workspaceId,'',undefined,undefined,learnerId,controller.signal);if(!controller.signal.aborted&&alive.current){if(value.id!==scope.workspaceId||learnerId&&value.learnerId!==learnerId)throw Error('学习身份已变化，请重新打开。');setLoaded(value);setError('');}}
  catch(cause){if(!controller.signal.aborted&&alive.current)setError((cause as Error).message);}
  finally{if(request.current===controller)request.current=null;}
 },[scope.workspaceId,learnerId,verified,onCourseRefresh]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;request.current?.abort();request.current=null;};},[]);
 useEffect(()=>{if(!verified)void load();},[verified,load]);
 const pending=course?.jobs.some(j=>j.kind==='chat'&&(j.scopeKey??'course')===key&&['queued','running'].includes(j.state));
 useEffect(()=>{if(!pending)return;const timer=setInterval(()=>{if(!document.hidden)void load();},2500);return()=>clearInterval(timer);},[load,pending]);
 const job=course?.jobs.find(j=>j.kind==='chat'&&(j.scopeKey??'course')===key),conversation=course?.artifacts.find(a=>a.kind==='conversation'&&(a.body.scopeKey??'course')===key);
 if(!course)return <div className="assistant-reading-state">{error?<div role="alert"><p>{uiText.error(error)}</p><Button variant="ghost" onClick={()=>void load()}>{uiText("重试")}</Button></div>:<LoadingState label={uiText("正在恢复对话…")}/>}</div>;
 return <CourseAssistant embedded composer={composer} onWorkingChange={onWorkingChange} courseId={scope.workspaceId} learnerId={course.learnerId} context={scope.context} contextLabel={scope.label} startRequest={startRequest} initialQuestion={initialQuestion} documents={course.documents} progressiveEnabled conversation={conversation} job={job} busy={!!job&&['queued','running'].includes(job.state)} onStarted={load} onClose={onClose} onSource={onSource}/>;
}
export function LearningAssistantListener({course,onCourseRefresh,learnerId,open:controlledOpen,onOpenChange}:{course?:CourseDetail;onCourseRefresh?:()=>Promise<void>;learnerId?:string;open?:boolean;onOpenChange?:(open:boolean)=>void}){
 const [request,setRequest]=useState<AssistantOpenDetail>(),[open,setOpen]=useState(false);
 const returnFocus=useRef<HTMLElement|null>(null),onChange=useRef(onOpenChange);onChange.current=onOpenChange;
 useEffect(()=>{const listener=(event:Event)=>{const detail=(event as CustomEvent<AssistantOpenDetail>).detail;returnFocus.current=detail.returnFocus??null;setRequest(detail);setOpen(true);onChange.current?.(true);};window.addEventListener('sushua:learning-assistant',listener);return()=>window.removeEventListener('sushua:learning-assistant',listener);},[]);
 return request?<LearningAssistant open={controlledOpen??open} scope={request.scope} course={course} onCourseRefresh={onCourseRefresh} learnerId={learnerId??course?.learnerId} initialQuestion={request.question} startRequest={request.startRequest} optimization={request.optimization} returnFocusRef={returnFocus} onOpenChange={value=>{setOpen(value);onChange.current?.(value);}}/>:null;
}
