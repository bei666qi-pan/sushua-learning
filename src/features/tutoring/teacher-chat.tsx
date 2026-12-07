'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {openLearningVisual} from '@/features/visuals/events';
import {explicitVisualRequest} from '@/features/visuals/model';
import {notifyEnergyChanged,EnergyRecoveryLink} from '@/features/energy/client';
import {AiDegradedState,aiFallbackKind} from '@/components/study/ai-degraded-state';
import React,{useEffect,useRef,useState,useSyncExternalStore,useId} from 'react';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {ArrowUp,ChevronUp,Globe,History,Square} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import type {TeacherSource} from './teacher-sources';
import {AiReplyRating} from '@/features/engagement/ai-reply-rating';
import {submitAiSignal} from '@/features/engagement/signals-client';
import {TeacherPulseCard} from '@/features/engagement/teacher-pulse-card';
import {createTeacherSession,shouldOfferTeacherPulse} from './teacher-session';
import {readTeacherStream} from './teacher-stream';
import {AssistantMessage} from '@/features/courses/assistant-message';
import {TeacherFace} from './teacher-face';
import {TeacherHelpActions} from './teacher-help-actions';
import {TeacherLearningSources} from './teacher-learning-sources';
import {AiActivity} from '@/components/ui/ai-activity';
import {QueueNotice} from '@/components/study/queue-notice';
const pulseStore='sushua:teacher-pulse';
export function TeacherChat({home=false,active=true,initialQuestion='',learnerId,inline=false,headerActions,context}:{context?:{id:string;text:string};home?:boolean;active?:boolean;initialQuestion?:string;learnerId?:string;inline?:boolean;headerActions?:React.ReactNode}){
 const uiText = useUiText();

 const actor=useRef(learnerId);
 const [session]=useState(()=>{const key=learnerId?'sushua.teacher-chat.v1:'+learnerId+(context?':'+context.id:''):undefined;let restore:unknown;try{if(key)restore=JSON.parse(sessionStorage.getItem(key)??'null');}catch{}return createTeacherSession({context:context?.text,restore,persist:key?value=>sessionStorage.setItem(key,JSON.stringify(value)):undefined,consent:async()=>{const current=await ensureSiteAiConsent();if(actor.current&&current!==actor.current)throw Error('学习身份已变化，请刷新页面。');actor.current=current;},answer:async(body,signal,onEvent,key)=>{
  const combined=AbortSignal.any([signal,AbortSignal.timeout(130000)]);
  const response=await fetch('/api/teacher-chat',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json',accept:'text/event-stream',...(key?{'idempotency-key':key}:{}),...(actor.current?{'x-expected-learner-id':actor.current}:{})},body,signal:combined});
  try{return await readTeacherStream(response,onEvent??(()=>{}),combined);}finally{notifyEnergyChanged();}
 }});});
 const [expanded,setExpanded]=useState(()=>{const saved=session.getSnapshot(),last=saved.messages.at(-1);return !!(saved.draft.trim()||last?.role==='user'||last?.incomplete);}),[source,setSource]=useState<TeacherSource>();
 const initialSent=useRef(!!context&&session.getSnapshot().messages.length>0);
 useEffect(()=>{let mounted=true;queueMicrotask(()=>{if(mounted&&active&&initialQuestion&&!initialSent.current){initialSent.current=true;setExpanded(true);session.edit();session.setDraft(initialQuestion);if(explicitVisualRequest(initialQuestion))openLearningVisual({learnerId:actor.current,target:{question:initialQuestion}});else void session.send();}});return()=>{mounted=false;};},[active,initialQuestion,session]);
 const {messages,draft,busy,queued,error,errorCode}=useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot);
 const log=useRef<HTMLDivElement>(null),follow=useRef(true),id=useId(),offering=useRef(false),pulseId=useRef('');
 const [pulse,setPulse]=useState<'idle'|'open'|'done'>(()=>{try{const value=localStorage.getItem(pulseStore);return value==='done'||value==='offered'?'done':'idle';}catch{return 'idle';}});
 useEffect(()=>()=>session.cancel(),[session]);
 useEffect(()=>{if(active&&follow.current&&log.current)log.current.scrollTop=log.current.scrollHeight;},[messages,busy,error,pulse,active,expanded]);
 useEffect(()=>{
  if(inline||pulse!=='idle'||!shouldOfferTeacherPulse(messages,busy)||offering.current)return;
  offering.current=true;pulseId.current=crypto.randomUUID();
  void submitAiSignal({id:pulseId.current,kind:'pulse',value:'offer'}).then(result=>{
   if(result?.already){localStorage.setItem(pulseStore,'done');setPulse('done');return;}
   localStorage.setItem(pulseStore,'offered');setPulse('open');
  }).catch(()=>{offering.current=false;});
 },[messages,busy,pulse,inline]);
 const setDraft=session.setDraft;const send=(retry=false)=>{if(!retry&&explicitVisualRequest(session.getSnapshot().draft)){openLearningVisual({learnerId:actor.current,target:{question:session.getSnapshot().draft}});return Promise.resolve();}setExpanded(true);follow.current=true;return session.send(retry);};
 function ask(text:string){if(busy)return;session.edit();setDraft(text);void send();}
 return <aside className={`upload-teacher ${inline?'home-learning-assistant':''}`} aria-labelledby={`${id}-title`}>
  <header className="upload-teacher-header"><TeacherFace size={inline?32:44} alt={uiText("小团子")}/><div><h2 id={`${id}-title`}>{inline?uiText("问小团子"):uiText("小团子")}</h2></div>{inline&&(headerActions||messages.length>0)&&<div className="home-assistant-header-actions">{headerActions}{messages.length>0&&<Button size="icon" variant="ghost" className="home-assistant-history" aria-label={expanded?uiText("收起对话"):uiText("查看历史对话")} onClick={()=>setExpanded(v=>!v)}>{expanded?<ChevronUp/>:<History/>}</Button>}</div>}</header>
  <div className="teacher-messages" hidden={inline&&!expanded} ref={log} role="log" aria-label={uiText("与小团子老师的对话")} aria-live="off" onScroll={()=>{const node=log.current;if(node)follow.current=node.scrollHeight-node.scrollTop-node.clientHeight<64;}}>
   {!messages.length?(inline?null:<div className="teacher-welcome"><p>{home?uiText("哪个知识点卡住了？一起聊聊吧。"):<>{uiText("有哪个知识点没想通？")}<br/>{uiText("也可以一起安排接下来的复习。")}</>}</p><div className="teacher-suggestions">{(home?['帮我理解一个知识点','一起安排复习计划']:['帮我安排复习计划','怎么记住容易混淆的知识点？']).map(text=><button key={text} type="button" onClick={()=>setDraft(uiText(text))}>{uiText(text)}<span aria-hidden="true">↗</span></button>)}</div></div>):messages.map((message,index)=>{const streaming=busy&&index===messages.length-1&&message.role==='assistant';return <div key={index} className={`teacher-turn teacher-turn-${message.role}`}>{message.role==='assistant'&&<TeacherFace size={32} alt=""/>}<div className={`teacher-message teacher-message-${message.role}`}><span className="sr-only">{message.role==='user'?uiText("你"):uiText("小团子老师")}：</span>{message.role==='assistant'?<AssistantMessage text={message.content}/>:message.content}{streaming&&<span className="teacher-caret" aria-hidden="true"/>}{message.sources?.length? <TeacherLearningSources sources={message.sources} onSource={setSource}/>:null}{message.webSources?.length?<div className="teacher-source-chips" aria-label={uiText("网页来源")}>{message.webSources.map(s=><a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer"><Globe size={13}/>{s.title}</a>)}</div>:null}{message.role==='assistant'&&!streaming&&!message.incomplete&&message.content.trim()&&messages[index-1]?.role==='user'&&<TeacherHelpActions question={messages[index-1].content}/>}{message.incomplete&&<small className="teacher-incomplete">{uiText("这段回复还没说完")}</small>}{message.role==='assistant'&&message.id&&!message.incomplete&&!streaming&&<AiReplyRating surface="teacher.chat" targetKey={message.id}/>}</div></div>;})}
   {!inline&&pulse==='open'&&<TeacherPulseCard onSubmit={async()=>{localStorage.setItem(pulseStore,'done');}}/>}
   {busy&&queued?<QueueNotice saved={false} chat onCancel={session.stop}/>:busy&&messages.at(-1)?.role!=='assistant'&&<AiActivity variant="chat" label={uiText("正在组织回答")}/>}
  </div>
  {!busy&&(!error||errorCode==='teacher_stopped')&&<span className="sr-only" role="status" aria-live="polite">{error?uiText("已停止回复"):messages.at(-1)?.role==='assistant'?uiText("小团子老师：{v0}", {v0: String(messages.at(-1)?.content)}):''}</span>}
  {error&&(errorCode==='teacher_stopped'?<div className="teacher-stopped"><p>{uiText("已停止回复")}</p><div><button type="button" className="study-text-link" onClick={()=>void send(true)}>{uiText("重新发送")}</button><button type="button" className="study-text-link" onClick={session.edit}>{uiText("修改问题")}</button></div></div>:<AiDegradedState code={errorCode} detail={aiFallbackKind(errorCode)==='unavailable'?error:undefined}>{errorCode==='authentication_required'&&<a className="study-text-link" href="/login?next=%2Fhome">{uiText("重新登录")}</a>}<button type="button" className="study-text-link" disabled={busy} onClick={()=>void send(true)}>{uiText("重新发送")}</button><button type="button" className="study-text-link" disabled={busy} onClick={session.edit}>{uiText("修改问题")}</button></AiDegradedState>)}
  {!error&&<EnergyRecoveryLink/>}
  <form className={`teacher-compose ${inline?'home-assistant-compose':''}`} onSubmit={event=>{event.preventDefault();follow.current=true;void send();}}><label className="sr-only" htmlFor={inline?'home-ai-question':`${id}-question`}>{uiText("向小团子老师提问")}</label><textarea id={inline?'home-ai-question':`${id}-question`} value={draft} maxLength={2000-(context?Math.min(context.text.length,1000)+2:0)} rows={inline?2:3} disabled={busy||!!error} placeholder={inline?uiText("问知识点、问怎么学…"):uiText("问知识、聊想法，或一起安排学习…")} onChange={event=>setDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();follow.current=true;void send();}}}/><div className="teacher-compose-actions">{inline&&!expanded&&<div className="home-assistant-suggestions">{[['怎么开始学','我第一次用速刷，怎么开始学习？'],['讲懂一个知识点','帮我理解一个知识点']].map(([label,question])=><Button key={question} type="button" size="sm" variant="ghost" aria-label={uiText(question)} disabled={busy} onClick={()=>ask(uiText(question))}>{uiText(label)}</Button>)}</div>}{!inline&&draft.length>0&&<span>{draft.length}/2000</span>}{busy?inline?<Button type="button" size="icon" className="home-assistant-send is-responding" aria-label={uiText("停止回复")} onClick={session.stop}><Square aria-hidden="true" fill="currentColor"/></Button>:<Button type="button" variant="secondary" className="teacher-stop" onClick={session.stop}>{uiText("停止")}<span aria-hidden="true">■</span></Button>:<Button type="submit" size={inline?'icon':'default'} className={inline?'home-assistant-send':undefined} aria-label={uiText("发送问题")} disabled={!!error||!draft.trim()}>{inline?<ArrowUp aria-hidden="true"/>:<>{uiText("发送")}<ArrowUp data-icon="inline-end"/></>}</Button>}</div></form>
  {!inline&&<p className="teacher-disclaimer">{uiText("AI 回答请结合来源核对。")}</p>}
  <Dialog open={!!source} onOpenChange={open=>{if(!open)setSource(undefined);}}><DialogContent className="teacher-source-dialog"><DialogTitle>{source?.title??uiText("资料来源")}</DialogTitle><DialogDescription>{uiText("第")}{source?.page} {uiText("页")}{source?.startMs!=null?` · ${Math.floor(source.startMs/60000)}:${String(Math.floor(source.startMs/1000)%60).padStart(2,'0')}`:''}</DialogDescription><p className="learning-source-quote">{source?.text}</p>{source&&<Button variant="outline" asChild><a href={`/learn/${source.workspaceId}?document=${source.documentVersionId}&view=source`}>{uiText("查看完整原文")}</a></Button>}{source?.classroomId&&source.startMs!=null&&<audio controls aria-label={uiText("回听资料原话")} src={`/api/v1/classrooms/${source.classroomId}/recording#t=${source.startMs/1000}`}/>}</DialogContent></Dialog>
 </aside>;
}
