'use client';
import {useUiText} from '@/i18n/text';

import {AiActivity} from '@/components/ui/ai-activity';
import {openLearningVisual} from '@/features/visuals/events';
import {explicitVisualRequest} from '@/features/visuals/model';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowUp,BookOpen,Check,ChevronDown,Copy,FileText,Globe,X} from 'lucide-react';
import type {WebCitation} from '@/features/ai/response-wire';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {Field,FieldGroup,FieldLabel} from '@/components/ui/field';
import {courseRequest,requestCourseJob} from './client';
import type {CourseArtifact,CourseJob,CourseSource,CourseChatSource} from './model';
import type {AssistantContext} from './assistant-context';
import {assistantVisualTarget} from './assistant-visual-target';
import {TeacherFace} from '@/features/tutoring/teacher-face';
import {AssistantMessage} from './assistant-message';
import {Collapsible} from 'radix-ui';
import {assistantAnswer,assistantSourceCitation,type AssistantAnswerBasis} from './assistant-answer';
import {learningIssueMessage,isUncertainLearningIssue} from '@/features/ai/learning-issue';

import {consumeAssistantStart,type AssistantStartRequest} from './assistant-events';
export type {AssistantStartRequest} from './assistant-events';
export type CourseMessage={role:'user'|'assistant';content:string;basis?:AssistantAnswerBasis;quote?:string;sources?:CourseChatSource[];webSources?:WebCitation[]};
export type CourseAssistantComposer={
 value:string;
 onChange:(value:string)=>void;
 inputRef:React.RefObject<HTMLTextAreaElement|null>;
};
type Props={composer?:CourseAssistantComposer;onWorkingChange?:(working:boolean)=>void;startRequest?:AssistantStartRequest;embedded?:boolean;context?:AssistantContext;initialQuestion?:string;progressiveEnabled?:boolean;courseId:string;learnerId?:string;conversation?:CourseArtifact;busy:boolean;documentVersionId?:string;
 documents?:Array<{versionId:string;title:string}>;onDocumentChange?:(id:string)=>void;contextLabel?:string;job?:CourseJob;
 onStarted:()=>void|Promise<void>;onClose:()=>void;onSource:(source:CourseSource)=>void};
function sourceLocation(source:CourseSource){
 if(source.startMs!=null){const seconds=Math.floor(source.startMs/1000);return `${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;}
 return source.page>0?`第 ${source.page} 页`:'查看原文';
}
function AssistantMark(){
 const uiText = useUiText();
return <TeacherFace size={28} alt={uiText("小团子")}/>;}

function AssistantThinking({sending,queued}:{sending:boolean;queued:boolean}){
 const uiText = useUiText();

 return <AiActivity variant="chat" state={queued?'queued':'running'} label={sending?uiText("正在发送问题"):queued?uiText("正在准备"):uiText("正在组织回答")} detail={!sending?'可稍后回来查看':undefined}/>;
}
export function CourseAssistant({
 embedded=false,composer,context,initialQuestion='',progressiveEnabled=false,
 courseId,learnerId,conversation,busy,documentVersionId,documents,onDocumentChange,
 contextLabel='课程学习',job,onStarted,onClose,onSource,startRequest,onWorkingChange,
}:Props){
 const uiText = useUiText();

 const startedRef=useRef(onStarted);startedRef.current=onStarted;
 const input=useRef<HTMLTextAreaElement>(null),viewport=useRef<HTMLDivElement>(null),locked=useRef(false),nearBottom=useRef(true);
 const startId=startRequest?.id;
 const selectionQuote=context?.kind==='selection'?context.quote:context?.kind==='classroom'?context.selection?.quote:undefined;
 const [storedText,setText]=useState(startId?'':initialQuestion),[sending,setSending]=useState(false),[error,setError]=useState('');
 const text=composer?.value??storedText,externalComposer=!!composer;
 const textRef=useRef(text);textRef.current=text;
 const [pending,setPending]=useState<{question:string;id?:string}|null>(null),[copied,setCopied]=useState<number>(),[hasNew,setHasNew]=useState(false);
 const [openSources,setOpenSources]=useState<number[]>([]);
 useEffect(()=>{if(copied===undefined)return;const timer=setTimeout(()=>setCopied(undefined),2000);return()=>clearTimeout(timer);},[copied]);
 const messages=(conversation?.body.messages??[]) as CourseMessage[];
 const [streamText,setStreamText]=useState('');
 const scopeKey=context?.kind==='classroom'?'classroom:'+context.classroomId:context?.kind==='selection'?'note:'+context.noteId:'course';
 const storageKey=learnerId?`sushua.assistant-draft.v1:${learnerId}:${courseId}:${scopeKey}`:undefined;
 useEffect(()=>{if(externalComposer)return;try{setText((startId?'':initialQuestion)||(storageKey?window.sessionStorage.getItem(storageKey)??'':''));}catch{setText('');}},[storageKey,initialQuestion,startId,externalComposer]);
 function draft(value:string){textRef.current=value;if(composer){composer.onChange(value);return;}setText(value);try{if(storageKey){if(value)window.sessionStorage.setItem(storageKey,value);else window.sessionStorage.removeItem(storageKey);}}catch{/* Draft still lives in this panel if browser storage is unavailable. */}}
 const pendingResolved=!!pending?.id&&(conversation?.id===pending.id||(job?.id===pending.id&&['complete','failed','cancelled'].includes(job.state)));
 const awaiting=!!pending&&!pendingResolved;
 const activeJob=job&&['queued','running'].includes(job.state)?job:undefined;
 const failedJob=job?.state==='failed'?job:undefined;
 const working=sending||busy||awaiting||!!activeJob;
 const errorMessage=learningIssueMessage(error);
 const failedMessage=failedJob?learningIssueMessage(failedJob.error??uiText("回答未完成，问题已保留。"),failedJob.errorCode):'';
 const uncertainFailure=isUncertainLearningIssue((failedJob?.errorCode??'')+' '+(failedJob?.error??''));
 useEffect(()=>{onWorkingChange?.(working);},[working,onWorkingChange]);
 const pendingQuestion=awaiting?pending?.question:(activeJob??failedJob)?.question;
 useEffect(()=>{
  const id=pending?.id??activeJob?.id;if(!progressiveEnabled||!id||typeof EventSource==='undefined')return;setStreamText('');
  const events=new EventSource(`/api/v1/workspaces/${courseId}/course/jobs/${id}/events`);events.addEventListener('snapshot',e=>{const value=JSON.parse((e as MessageEvent).data);setStreamText(value.text??'');if(['complete','failed','cancelled'].includes(value.state)){events.close();void startedRef.current();}});return()=>events.close();
 },[progressiveEnabled,courseId,pending?.id,activeJob?.id]);
 const scrollBottom=()=>{const element=viewport.current;if(element)element.scrollTop=element.scrollHeight;nearBottom.current=true;setHasNew(false);};
 useLayoutEffect(()=>{
  if(!messages.length&&!pendingQuestion&&!working){if(viewport.current)viewport.current.scrollTop=0;return;}
  if(nearBottom.current)scrollBottom();else setHasNew(true);
 },[messages.length,conversation?.id,pendingQuestion,working,streamText]);
 useEffect(()=>{
  const element=viewport.current;if(!element)return;
  const follow=()=>{if(nearBottom.current)element.scrollTop=element.scrollHeight;};
  const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(follow);
  observer?.observe(element);
  window.addEventListener('resize',follow);
  return()=>{observer?.disconnect();window.removeEventListener('resize',follow);};
 },[]);
 async function send(questionOverride?:string){
  const question=(questionOverride??text).trim();if(!question||locked.current||working)return;
  if(explicitVisualRequest(question)){openLearningVisual({learnerId,target:assistantVisualTarget(courseId,context,question)});return;}
  locked.current=true;setSending(true);setError('');setStreamText('');setPending({question});nearBottom.current=true;
  try{const result=await requestCourseJob(courseId,'chat',{question,conversationId:conversation?.id,documentVersionId,...(context?{context}:{})});setPending({question,id:result.id});if(textRef.current.trim()===question)draft('');await onStarted();}
  catch(e){setPending(null);if(questionOverride&&!textRef.current.trim())draft(question);setError(e instanceof Error?e.message:'发送失败，请重试。');}
  finally{locked.current=false;setSending(false);}
 }
 const startRef=useRef<(question:string)=>void>(()=>{});
 startRef.current=question=>{if(working){if(!textRef.current.trim())draft(question);}else void send(question);};
 useEffect(()=>{
  if(!learnerId||!startRequest||startRequest.learnerId!==learnerId||!consumeAssistantStart(learnerId,courseId,startRequest.id))return;
  startRef.current(startRequest.question);
 },[learnerId,courseId,startRequest,working]);
 async function retryJob(){
  if(!failedJob||locked.current||working)return;
  locked.current=true;setSending(true);setError('');
  try{await courseRequest(courseId,'jobs',{action:'retry',id:failedJob.id});setPending({id:failedJob.id,question:failedJob.question??''});await onStarted();}
  catch(e){setError(e instanceof Error?e.message:'暂时无法重试。');}
  finally{locked.current=false;setSending(false);}
 }
 async function copy(content:string,index:number){try{await navigator.clipboard.writeText(content);setCopied(index);}catch{setError('暂时无法复制，请选中回答文字后复制。');}}
 return <aside className="v2-assistant" aria-label={uiText("课程学习助手")} onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.stopPropagation();onClose();}}}>
  {!embedded&&<header><span><span className="v2-assistant-emblem"><AssistantMark/></span>{uiText("AI 助手")}</span><Button autoFocus size="icon" variant="ghost" aria-label={uiText("关闭学习助手")} onClick={onClose}><X/></Button></header>}
  {(!embedded||onDocumentChange)&&<div className="v2-assistant-scope"><label><BookOpen size={16}/><span className="sr-only">{uiText("回答资料范围")}</span><select aria-label={uiText("回答资料范围")} value={documentVersionId??''} disabled={working||!onDocumentChange} onChange={e=>onDocumentChange?.(e.target.value)}><option value="">{contextLabel}</option>{documents?.map(d=><option value={d.versionId} key={d.versionId}>{d.title}</option>)}</select></label><span>{uiText("当前：")}{contextLabel}</span></div>}
  <div className="v2-conversation" ref={viewport} role="log" aria-label={uiText("课程答疑记录")} aria-live="off" onScroll={()=>{const el=viewport.current;if(el){nearBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<60;if(nearBottom.current)setHasNew(false);}}}>
   {!messages.length&&!pendingQuestion&&!working&&context?.kind!=='selection'&&<div className="v2-tutor-welcome"><span className="v2-welcome-emblem"><AssistantMark/></span><h3>{uiText("把疑问，慢慢理清。")}</h3><p>{uiText("输入知识点或粘贴题目，一起梳理思路。")}</p></div>}
   {messages.map((m,i)=>{
    const answer=assistantAnswer(m.content,m.basis),sourceCount=(m.sources?.length??0)+(m.webSources?.length??0);
    return <article className={`v2-message ${m.role}`} key={`${i}:${m.role}`}>
     <strong className="sr-only">{m.role==='user'?uiText("你的问题"):uiText("学习助手")}</strong>
     {m.role==='assistant'?<>{answer.basis&&<span className="assistant-answer-basis">{answer.basis==='general'?uiText("通用解释"):uiText("含通用解释")}</span>}<AssistantMessage text={answer.text} sources={m.sources} onSource={onSource}/></>:<><p>{m.content}</p>{m.quote&&m.quote!==selectionQuote&&<blockquote className="assistant-message-quote">{m.quote}</blockquote>}</>}
     {m.role==='assistant'&&<Collapsible.Root className="assistant-message-footer" open={openSources.includes(i)} onOpenChange={open=>setOpenSources(previous=>open?[...previous,i]:previous.filter(index=>index!==i))}>
      <div className="assistant-message-footer-row">
       {sourceCount>0&&<Collapsible.Trigger asChild><Button size="sm" variant="ghost" className="assistant-answer-sources"><FileText aria-hidden="true"/>{uiText("来源 ·")}{sourceCount}<ChevronDown className="assistant-sources-chevron" aria-hidden="true"/></Button></Collapsible.Trigger>}
       <div className="v2-message-actions"><Button size="icon" variant="ghost" aria-label={copied===i?uiText("已复制"):uiText("复制")} onClick={()=>void copy(answer.text,i)}>{copied===i?<Check/>:<Copy/>}</Button><Button size="sm" variant="ghost" onClick={()=>(composer?.inputRef??input).current?.focus()}>{uiText("继续追问")}</Button></div>
      </div>
      {sourceCount>0&&<Collapsible.Content className="assistant-sources-content">
       {!!m.sources?.length&&<div className="v2-answer-sources" aria-label={uiText("回答来源")}>{m.sources.map((source,index)=><button type="button" className="v2-source-chip" key={`${source.id}:${index}`} onClick={()=>onSource(source)}><FileText size={16}/><span>{uiText("来源")} {assistantSourceCitation(m.content,m.sources!,index)} · {source.title}<small>{sourceLocation(source)}</small></span></button>)}</div>}
       {!!m.webSources?.length&&<div className="teacher-source-chips" aria-label={uiText("网页来源")}>{m.webSources.map(source=><a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer"><Globe size={13} aria-hidden="true"/>{source.title}</a>)}</div>}
      </Collapsible.Content>}
     </Collapsible.Root>}
    </article>;
   })}
   {pendingQuestion&&<article className="v2-message user"><strong className="sr-only">{uiText("你的问题")}</strong><p>{pendingQuestion}</p></article>}
   {(working||failedJob)&&streamText&&<article className="v2-message assistant"><strong className="assistant-stream-status">{working?uiText("正在回答"):uiText("未完成的回答 · 草稿")}</strong>{assistantAnswer(streamText).basis&&<span className="assistant-answer-basis">{assistantAnswer(streamText).basis==='general'?uiText("通用解释"):uiText("含通用解释")}</span>}<AssistantMessage text={assistantAnswer(streamText).text}/></article>}{working&&!streamText&&<AssistantThinking sending={sending} queued={activeJob?.state==='queued'}/>}
   {failedJob&&!working&&!uncertainFailure&&<div className="v2-recovery">{failedMessage&&<p role="alert">{uiText.error(failedMessage,failedJob.errorCode)}</p>}<Button variant="ghost" onClick={()=>void retryJob()}>{uiText("重试回答")}</Button></div>}
  </div>
  {hasNew&&<Button className="v2-new-message" variant="secondary" size="sm" onClick={scrollBottom}><ArrowDown data-icon="inline-start"/>{uiText("查看最新消息")}</Button>}
  {composer?errorMessage&&<p className="v2-assistant-error" role="alert">{uiText.error(errorMessage)}</p>:<footer className="v2-assistant-footer">
   {errorMessage&&<p className="v2-assistant-error" role="alert">{uiText.error(errorMessage)}</p>}
   <form className="v2-chat-form" onSubmit={e=>{e.preventDefault();void send();}}><FieldGroup><Field><FieldLabel className="sr-only" htmlFor="course-assistant-input">{uiText("向课程助手提问")}</FieldLabel><Textarea id="course-assistant-input" ref={input} aria-label={uiText("向课程助手提问")} placeholder={context?.kind==='selection'?uiText("继续问这段内容…"):uiText("输入你的疑问…")} value={text} maxLength={4000} onChange={e=>draft(e.target.value)} rows={2} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();void send();}}}/></Field></FieldGroup><Button type="submit" size="icon" aria-label={working?uiText("正在处理问题"):uiText("发送问题")} disabled={working||!text.trim()}><ArrowUp/></Button></form>
  </footer>}
 </aside>;
}
