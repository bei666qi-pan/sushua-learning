'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {AiActivity} from '@/components/ui/ai-activity';
import {NoteDocument} from './note-document';
import {generatedMarkdownDocument} from './note-content';
import {courseRequest} from './client';
import type {CourseSource} from './model';
import type {NoteDraftSnapshot,NoteDraftPart} from './note-stream';

export function mergeNoteDraft(previous:NoteDraftSnapshot|undefined,incoming:NoteDraftSnapshot,replace=false):NoteDraftSnapshot{
 if(previous&&incoming.attempt<previous.attempt)return previous;
 const parts=new Map((replace&&!previous?[]:previous?.parts??[]).map(part=>[part.part,part]));
 for(const part of incoming.parts){const old=parts.get(part.part);if(!old||part.revision>=old.revision)parts.set(part.part,part);}
 return {...incoming,parts:[...parts.values()].sort((a,b)=>a.part-b.part)};
}
function DraftPart({part,onSource,showSources}:{part:NoteDraftPart;onSource?:(source:CourseSource)=>void;showSources:boolean}){
 const uiText = useUiText();

 const content=React.useMemo(()=>generatedMarkdownDocument(part.markdown,part.sources),[part.markdown,part.sources]);
 return <NoteDocument content={content} sources={part.sources} onSource={onSource} label={uiText("正在生成的笔记")} sourceControl={false} sourcesVisible={showSources} streaming/>;
}
export function NoteDraft({workspaceId,kind,id,learnerId,onReady,onSource,onRetry,retrying=false,refreshRevision=0}:{workspaceId:string;kind:'job'|'section';id:string;learnerId?:string;onReady?:(artifactId:string)=>void;onSource?:(source:CourseSource)=>void;onRetry?:()=>void;retrying?:boolean;refreshRevision?:number}){
 const uiText = useUiText();

 const [snapshot,setSnapshot]=useState<NoteDraftSnapshot>(),[connection,setConnection]=useState(''),[connectionFailed,setConnectionFailed]=useState(false),[newContent,setNewContent]=useState(false),[showSources,setShowSources]=useState(false);
 const frame=useRef<HTMLElement>(null),end=useRef<HTMLDivElement>(null),following=useRef(true),notified=useRef('');
 const callbacks=useRef({onReady});callbacks.current={onReady};
 useEffect(()=>{
  let alive=true,events:EventSource|undefined,timer:ReturnType<typeof setTimeout>|undefined,done=false,failures=0;
  const controller=new AbortController();setConnection('');setConnectionFailed(false);notified.current='';following.current=true;setNewContent(false);
  const accept=(value:NoteDraftSnapshot,replace=false)=>{if(!alive)return;setSnapshot(previous=>mergeNoteDraft(previous,value,replace));setConnection('');failures=0;done=['complete','failed','cancelled'].includes(value.state);if(done){events?.close();clearTimeout(timer);}if(value.state==='complete'&&value.artifactId&&notified.current!==value.artifactId){notified.current=value.artifactId;callbacks.current.onReady?.(value.artifactId);}};
  const read=async()=>{try{accept(await courseRequest<NoteDraftSnapshot>(workspaceId,`note-generations/${kind}/${id}`,undefined,undefined,learnerId,controller.signal),true);}catch(cause){if(!alive||controller.signal.aborted)return;if(['not_found','learner_changed'].includes((cause as {code?:string}).code??'')){done=true;events?.close();setConnectionFailed(true);setConnection((cause as Error).message);}else{setConnection('正在重新连接…');failures++;}}if(!done&&alive)timer=setTimeout(()=>void read(),Math.min(30000,5000*2**Math.min(failures,2)));};
  const connect=()=>{
   events?.close();clearTimeout(timer);if(!alive||done||document.visibilityState==='hidden')return;
   if(typeof EventSource==='undefined'){void read();return;}
   events=new EventSource(`/api/v1/workspaces/${workspaceId}/course/note-generations/${kind}/${id}/events`);
   for(const type of ['snapshot','patch'])events.addEventListener(type,event=>{try{accept(JSON.parse((event as MessageEvent).data),type==='snapshot');}catch{setConnection('正在重新连接…');}});
   const fallback=()=>{if(!alive||done)return;if(++failures>=2)setConnection('正在重新连接…');clearTimeout(timer);timer=setTimeout(()=>void read(),5000);};
   events.addEventListener('unavailable',fallback);events.onerror=fallback;
  };
  const visible=()=>{if(document.visibilityState==='hidden'){events?.close();clearTimeout(timer);}else connect();};
  document.addEventListener('visibilitychange',visible);connect();
  return()=>{alive=false;controller.abort();events?.close();clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
 },[workspaceId,kind,id,learnerId,refreshRevision]);
 useEffect(()=>{
  const scroll=()=>{const target=frame.current;if(!target)return;const rect=target.getBoundingClientRect();following.current=rect.bottom<=window.innerHeight+120&&rect.top<window.innerHeight;};
  const wheel=(event:WheelEvent)=>{if(event.deltaY<0)following.current=false;};
  window.addEventListener('scroll',scroll,{passive:true});window.addEventListener('wheel',wheel,{passive:true});return()=>{window.removeEventListener('scroll',scroll);window.removeEventListener('wheel',wheel);};
 },[]);
 const version=snapshot?.parts.map(p=>`${p.part}:${p.revision}`).join(':');
 useEffect(()=>{if(!snapshot?.parts.some(p=>p.markdown))return;if(following.current){const target=end.current;if(target&&target.getBoundingClientRect().bottom>window.innerHeight-80)target.scrollIntoView({block:'end',behavior:'auto'});}else setNewContent(true);},[version,snapshot]);
 const readable=snapshot?.parts.some(p=>p.markdown.trim()),pending=(!snapshot||['queued','running'].includes(snapshot.state))&&!connectionFailed;
 useEffect(()=>{const target=frame.current;if(!readable||!target||typeof ResizeObserver==='undefined')return;const observer=new ResizeObserver(()=>{if(following.current&&end.current&&end.current.getBoundingClientRect().bottom>window.innerHeight-80)end.current.scrollIntoView({block:'end',behavior:'auto'});});observer.observe(target);return()=>observer.disconnect();},[readable]);
 return <section ref={frame} className="course-note-draft" aria-label={uiText("笔记生成预览")}>
  {(readable||!pending)&&<header><span>{!pending&&(snapshot?.state==='complete'?uiText("笔记已准备好"):readable?uiText("生成未完成，已保留内容"):uiText("笔记暂未生成"))}</span>{readable&&<Button size="sm" variant="ghost" aria-pressed={showSources} onClick={()=>setShowSources(v=>!v)}>{showSources?uiText("隐藏来源"):uiText("显示来源")}</Button>}</header>}
  {pending&&<AiActivity variant={readable?'inline':'content'} state={connection?'reconnecting':snapshot?.state==='queued'?'queued':'running'} label={connection|| (readable?uiText("正在继续整理"):snapshot?.state==='queued'?uiText("正在准备"):uiText("正在整理笔记"))} skeleton={!readable&&!connection}/> }
  {snapshot?.parts.filter(p=>p.markdown.trim()).map(part=><DraftPart key={part.part} part={part} onSource={onSource} showSources={showSources}/>)}
  {snapshot?.state==='failed'&&onRetry&&<Button variant="outline" disabled={retrying} onClick={onRetry}>{retrying?uiText("正在恢复…"):uiText("重试生成")}</Button>}
  {connection&&!pending&&<p role="status" className="course-note-draft-status">{connection}</p>}
  {newContent&&pending&&<Button className="course-note-new-content" variant="secondary" size="sm" onClick={()=>{following.current=true;setNewContent(false);end.current?.scrollIntoView({block:'end',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}}>{uiText("新内容 ↓")}</Button>}
  <div ref={end} aria-hidden="true"/>
 </section>;
}
