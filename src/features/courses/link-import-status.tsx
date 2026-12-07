'use client';
import {useUiText} from '@/i18n/text';

import {LiveTranscriptPreview} from './transcript-preview-view';
import {AiActivity} from '@/components/ui/ai-activity';
import {WaitingRunner} from '../uploads/waiting-runner';
import React,{useEffect,useRef,useState} from 'react';
import {AlertCircle,ArrowRight,ArrowUpRight,CheckCircle2,ChevronDown,RotateCcw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Alert,AlertDescription,AlertTitle} from '@/components/ui/alert';
import {EnergyRecoveryLink} from '@/features/energy/client';
import {energyFailureCode} from '@/features/energy/model';
import {courseRequest} from './client';
import {CourseError} from './common';
import {timeLabel} from './progressive-model';
import type {ImportedEpisode,LinkImportList} from './link-contract';

export const linkStageLabels:Record<string,string>={waiting:'等待处理',queued:'等待处理',subtitles:'读取字幕',transcribing:'转写音频',parsing:'整理资料',notes:'整理笔记',complete:'已完成',failed:'导入未完成',cancelled:'已取消'};
const unfinished=(episode:ImportedEpisode)=>!['complete','failed','cancelled'].includes(episode.stage);
function notesHref(courseId:string,episode:ImportedEpisode){
 return `/courses/${courseId}?tab=notes&${episode.sessionId?`session=${episode.sessionId}`:`note=${episode.noteId}`}`;
}
export function LinkImportsStatus({courseId,revision=0,submitted=false,onChooseMore,onImportsChange}:{courseId:string;revision?:number;submitted?:boolean;onChooseMore?:()=>void;onImportsChange?:(hasImports:boolean)=>void}){
 const uiText = useUiText();

 const [data,setData]=useState<LinkImportList>({episodes:[]});
 const [gameStarted,setGameStarted]=useState(false);
 const [error,setError]=useState(''),[readError,setReadError]=useState(''),[errorCode,setErrorCode]=useState(''),[busy,setBusy]=useState(false),[reading,setReading]=useState(false),[refresh,setRefresh]=useState(0);
 const courseRevision=useRef(0),importsChanged=useRef(onImportsChange);importsChanged.current=onImportsChange;
 useEffect(()=>{courseRevision.current++;setGameStarted(false);setData({episodes:[]});setError('');setReadError('');setErrorCode('');setBusy(false);},[courseId]);
 useEffect(()=>{
  let alive=true,pending=false;
  async function load(){
   if(pending||document.visibilityState==='hidden')return;
   pending=true;setReading(true);
   try{
    const next=await courseRequest<LinkImportList>(courseId,'link-imports');
    if(alive){
     setData(previous=>({...next,episodes:[...new Map([...previous.episodes,...next.episodes].map(e=>[e.id,e])).values()],nextCursor:previous.episodes.length>100?previous.nextCursor:next.nextCursor}));
     setReadError('');importsChanged.current?.(next.episodes.length>0);
    }
   }catch(e){if(alive){const denied=['not_found','unauthorized','forbidden'].includes((e as {code?:string}).code??'');if(denied)setData({episodes:[]});setReadError(denied?'课程已不可用，或你没有访问权限。':'暂时无法更新导入进度。');}}
   finally{pending=false;if(alive)setReading(false);}
  }
  void load();const timer=setInterval(()=>void load(),4000);window.addEventListener('online',load);document.addEventListener('visibilitychange',load);
  return()=>{alive=false;clearInterval(timer);window.removeEventListener('online',load);document.removeEventListener('visibilitychange',load);};
 },[courseId,revision,refresh]);
 async function control(action:'cancel'|'retry'|'resume',episodeId?:string){
  const scope=courseRevision.current;setBusy(true);setError('');setErrorCode('');
  try{await courseRequest(courseId,'link-imports',{action,episodeId});if(scope===courseRevision.current)setRefresh(x=>x+1);}
  catch(e){if(scope===courseRevision.current){setError((e as Error).message);setErrorCode((e as {code?:string}).code??'');}}
  finally{if(scope===courseRevision.current)setBusy(false);}
 }
 async function more(){
  const scope=courseRevision.current;setBusy(true);
  try{const next=await courseRequest<LinkImportList>(courseId,`link-imports?cursor=${data.nextCursor}`);if(scope===courseRevision.current){setData(old=>({...next,episodes:[...new Map([...old.episodes,...next.episodes].map(e=>[e.id,e])).values()]}));setReadError('');}}
  catch{if(scope===courseRevision.current)setReadError('暂时无法读取更多分集。');}
  finally{if(scope===courseRevision.current)setBusy(false);}
 }
 if(!data.episodes.length&&!error&&!readError&&!submitted)return null;
 const failed=data.episodes.filter(e=>e.stage==='failed'),retryable=failed.filter(e=>e.canRetry!==false),remaining=data.episodes.filter(e=>e.stage!=='failed');
 const videosOnly=data.episodes.length>0&&data.episodes.every(e=>e.bvid.startsWith('youtube:'));
 const complete=data.episodes.filter(e=>e.stage==='complete').length,pending=data.episodes.some(unfinished);
 const quotaPaused=data.waitingReasonCode==='daily_limit'&&data.nextCursor===undefined&&data.episodes.some(e=>e.stage==='waiting')&&!data.episodes.some(e=>unfinished(e)&&e.stage!=='waiting');
 const active=pending&&!quotaPaused;
 const readable=data.episodes.filter(e=>!!e.noteId||!!e.sessionId&&!!e.readySections).sort((a,b)=>a.bvid===b.bvid?a.page-b.page:0),first=readable[0];
 const streaming=data.episodes.find(e=>e.sessionId&&unfinished(e));
 const sections=readable.reduce((sum,e)=>sum+(e.readySections??0),0);
 const unknown=!data.episodes.length&&!submitted;
 const state=first?'ready':unknown?'unknown':active||!data.episodes.length?'processing':failed.length?'attention':complete===data.episodes.length?'complete':'paused';
 const title=first?'可以开始学习了':unknown?'暂时无法读取进度':quotaPaused?'处理次数已用完':state==='processing'?'正在整理课程':failed.length?retryable.length?(videosOnly?'有视频需要重试':'有分集需要重试'):(videosOnly?'有视频未完成':'有分集未完成'):state==='complete'?'整理已完成':'整理已暂停';
 const description=first?[sections?uiText('已整理好 {count} 个小节。',{count:sections}):uiText('已有 {count} 集笔记可以阅读。',{count:readable.length}),active?uiText('其余内容会继续补充，无需等全部完成。'):''].filter(Boolean).join(' '):uiText(unknown?'请重新连接后查看。':quotaPaused?(videosOnly?'视频已保存，次数恢复后会继续处理。':'分集已保存，次数恢复后会继续处理。'):state==='processing'?'笔记整理好后，即可在课程中阅读。':failed.length?retryable.length?(videosOnly?'已保存的内容会保留，仅重试未完成的视频。':'已保存的内容会保留，仅重试未完成的分集。'):'已保存的内容会保留。':state==='complete'?'已保存到课程中。':videosOnly?'可以继续整理未完成的视频。':'可以继续整理未完成的分集。');
 const activity=<AiActivity variant="inline" state={readError?'reconnecting':unknown?'reconnecting':quotaPaused&&!first?'paused':state==='processing'||active?'running':state==='complete'||state==='ready'?'complete':'failed'} label={title} detail={description}/>;
 return <section className="v2-link-progress" aria-label={uiText("网课导入进度")} aria-busy={busy}>
  <div className="v2-link-next-step" data-state={state}>
   {!first&&streaming?.sessionId&&<LiveTranscriptPreview workspaceId={courseId} sessionId={streaming.sessionId}/>}
   {(active||state==='processing'||gameStarted)?<WaitingRunner key={courseId} filename="" message={title} state={active||state==='processing'?'processing':first||state==='complete'?'complete':'failed'} readyCount={readable.length} onStart={()=>setGameStarted(true)} skeleton={false} footer={null} statusContent={()=>activity}/>:activity}
   {!first&&streaming&&<div className="v2-link-reading-entry"><strong>{streaming.title}</strong><Button asChild><a href={notesHref(courseId,streaming)}>{uiText("边生成边看")}<ArrowRight data-icon="inline-end"/></a></Button></div>}
   {first&&<div className="v2-link-reading-entry"><div><span>{uiText("推荐先读")}</span><strong>{first.title}</strong></div><Button asChild><a href={notesHref(courseId,first)}>{uiText("阅读笔记")}<ArrowRight data-icon="inline-end"/></a></Button></div>}
   <div className="v2-link-progress-actions">
    {!!retryable.length&&<Button variant={first?'outline':'default'} disabled={busy} onClick={()=>void control('retry')}><RotateCcw data-icon="inline-start"/>{busy?uiText("正在处理…"):uiText("重试失败项")}</Button>}
    {data.episodes.some(e=>e.stage==='cancelled'&&e.canRetry!==false)&&<Button variant={first||retryable.length?'outline':'default'} disabled={busy} onClick={()=>void control('resume')}>{uiText("继续已取消项")}</Button>}
    {!first&&<Button variant="ghost" className="v2-link-course-return" asChild><a href={`/courses/${courseId}`}>{uiText("返回课程")}<ArrowRight data-icon="inline-end"/></a></Button>}
   </div>
  </div>
  {readError&&<Alert className="v2-link-refresh-notice" role="status"><AlertDescription><span>{uiText(readError)}{first?uiText("已整理的笔记仍可阅读。"):''}</span><Button variant="ghost" disabled={reading} onClick={()=>setRefresh(x=>x+1)}>{reading?uiText("正在连接…"):uiText("重新连接")}</Button></AlertDescription></Alert>}
  <CourseError message={uiText.error(error)} code={errorCode}/>
  {!!data.episodes.length&&<>
   {data.waitingReason&&(!quotaPaused||!!first)&&<p className="v2-link-waiting">{videosOnly?uiText("已提交导入"):uiText(data.waitingReason)}</p>}
   {failed.map(e=><Alert key={e.id} className="v2-link-failure" role="status"><AlertCircle aria-hidden="true"/><AlertTitle>{e.title}</AlertTitle><AlertDescription>
    <p>{e.error??uiText(videosOnly?"这个视频暂未完成，已有内容已保留。请稍后重试。":"这集暂未完成，已有内容已保留。请稍后重试。")}</p>
    <div className="v2-link-recovery"><EnergyRecoveryLink code={energyFailureCode(e.error)}/>
     {!!e.readySections&&<Button variant="outline" asChild><a href={notesHref(courseId,e)}>{uiText("先看已完成笔记")}</a></Button>}
     {failed.length>1&&e.canRetry!==false&&<Button variant="outline" disabled={busy} onClick={()=>void control('retry',e.id)}>{uiText("重试这一集")}</Button>}
     <a href={e.url} target="_blank" rel="noreferrer">{uiText("原视频")}<ArrowUpRight size={14}/></a>
    </div>
   </AlertDescription></Alert>)}
   <details className="v2-link-status-details">
    <summary><span className="v2-link-details-label">{uiText(videosOnly?"视频进度":"分集进度")}</span><span className="v2-link-progress-count">{complete} / {data.episodes.length}{data.nextCursor!==undefined?'＋':''} {uiText(videosOnly?"个视频已完成":"集已完成")}</span><ChevronDown size={16} aria-hidden="true"/></summary>
    {!!remaining.length&&<>
    <ol className="v2-link-episodes v2-link-status-list">{remaining.map(e=><li key={e.id}>
     <span className="v2-episode-number">{String(e.page).padStart(2,'0')}</span>
     <div className="v2-link-status-copy"><strong>{e.title}</strong><p data-complete={e.stage==='complete'}>{e.stage==='complete'&&<CheckCircle2 size={13} aria-hidden="true"/>}{uiText(linkStageLabels[e.stage]??'等待处理')}{unfinished(e)&&!!e.transcribedThroughMs&&uiText(" · 已转写 {v0} / {v1}", {v0: String(timeLabel(e.transcribedThroughMs)),v1: String(timeLabel(Math.round(e.duration*1000)))})}</p>
      {!!e.readySections&&<p>{uiText('已有 {count} 个小节可读，已整理至 {time}',{count:e.readySections,time:timeLabel(e.preparedThroughMs??0)})}</p>}
     </div>
     <div className="v2-link-row-actions">{(e.noteId||e.sessionId&&!!e.readySections)&&<Button variant="outline" asChild><a href={notesHref(courseId,e)} aria-label={uiText("阅读{v0}的笔记", {v0: String(e.title)})}>{uiText("阅读笔记")}</a></Button>}<a href={e.url} target="_blank" rel="noreferrer">{uiText("原视频")}<ArrowUpRight size={14} aria-hidden="true"/></a></div>
    </li>)}</ol>
   </>}
   {data.nextCursor!==undefined&&<Button disabled={busy} variant="ghost" onClick={()=>void more()}>{uiText("更多分集")}</Button>}
   <div className="v2-link-progress-tools">{onChooseMore&&<Button variant="ghost" onClick={onChooseMore}>{uiText(videosOnly?"继续导入":"继续选择分集")}</Button>}{pending&&<Button variant="ghost" disabled={busy} onClick={()=>void control('cancel')}>{uiText("取消剩余任务")}</Button>}</div>
   </details>
  </>}
  {!data.episodes.length&&onChooseMore&&<Button variant="ghost" className="v2-link-choose-more" onClick={onChooseMore}>{uiText("继续选择分集")}</Button>}
 </section>;
}
