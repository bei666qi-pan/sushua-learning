'use client';
import {useUiText} from '@/i18n/text';

import {trackLearningEvent} from '@/features/analytics/tracker';
import {learningFetch} from '@/features/auth/learning-session';
import React,{useEffect,useState} from 'react';
import Link from 'next/link';
import {ArrowRight,Mic} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {LoadingState} from '@/components/ui/loading-state';
import {StarterHome} from '@/features/first-learning/home';
import {canShowStarterHome} from '@/features/first-learning/home-state';
import {HomeLearningIntro} from './home-intro';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {useStudyLibrary} from '@/features/workspace/use-study-library';
import {recentDestination} from '@/features/workspace/recent-study';
import {bankProgressKey} from '@/features/quiz/bank-progress';
import {rankActions,type LearningAction} from '@/features/continuity/model';
import {useClassroomRecording} from './classroom-recording-session';
import {canContinueRecording} from './classroom-model';
import {classroomCache} from './classroom-cache';
import {HomeLearningAssistant} from './home-assistant';
import {HomeLearningActions} from './home-learning-actions';
import {CourseError} from './common';
import type {TodaySnapshot} from './today-model';
import type {ClassroomDraft} from './classroom-model';
async function readToday(signal:AbortSignal):Promise<TodaySnapshot>{
 const response=await learningFetch('/api/v1/today',{cache:'no-store',credentials:'same-origin',signal});const body=await response.json().catch(()=>null);
 if(!response.ok||!Array.isArray(body?.data?.items))throw Error(body?.error?.message??'学习记录暂时无法读取，请重试。');return body.data;
}
export function CourseHome({starterEnabled=false,previewStarter=false}:{starterEnabled?:boolean;previewStarter?:boolean}){
 const uiText = useUiText();

 const [snapshot,setSnapshot]=useState<TodaySnapshot>(),[local,setLocal]=useState<ClassroomDraft[]>([]),[focusedId,setFocusedId]=useState<string>();
 const {error,reload}=useResumableRead(readToday,setSnapshot),library=useStudyLibrary(true),{recent}=library;
 const [localRead,setLocalRead]=useState<{learnerId?:string;ready:boolean;hasHistory:boolean;error:string}>({ready:false,hasHistory:false,error:''});
 const [localRevision,setLocalRevision]=useState(0);
 useEffect(()=>{const refresh=()=>reload();window.addEventListener('sushua:continuity-changed',refresh);return()=>window.removeEventListener('sushua:continuity-changed',refresh);},[reload]);
 useEffect(()=>{
  const learnerId=snapshot?.learnerId;let alive=true;setLocal([]);setLocalRead({learnerId,ready:false,hasHistory:false,error:''});
  void (async()=>{
   try{
    const deviceId=localStorage.getItem('sushua.classroom-device');
    const rows=typeof indexedDB==='undefined'?[]:await Promise.all([learnerId?classroomCache.list(learnerId):Promise.resolve([]),deviceId?classroomCache.list('device:'+deviceId):Promise.resolve([])]);
    const drafts=rows.flat();
    const pending=await Promise.all(drafts.map(async draft=>({draft,pending:canContinueRecording(draft)||!draft.stopped||!draft.workspaceId||(await classroomCache.parts(draft.id,draft.ownerId)).some(p=>!p.uploaded)||(await classroomCache.attachments(draft.id,draft.ownerId)).some(p=>!p.documentVersionId)})));
    if(alive){setLocal(pending.filter(r=>r.pending).map(r=>r.draft));setLocalRead({learnerId,ready:true,hasHistory:!!drafts.length,error:''});}
   }catch{if(alive)setLocalRead({learnerId,ready:false,hasHistory:false,error:'本机录音记录暂时无法读取，请重试。'});}
  })();
  return()=>{alive=false;};
 },[snapshot?.learnerId,localRevision]);
 useEffect(()=>{try{const opened=Number(sessionStorage.getItem('sushua:continuation-opened'));if(opened&&Date.now()-opened<30000)trackLearningEvent('continuation_backtracked');sessionStorage.removeItem('sushua:continuation-opened');}catch{}},[]);
 const active=!!local.length||snapshot?.learningState==='active'||snapshot?.starterEligible===false||!!snapshot?.items.length||!!recent||!!library.items.length;
 const session=useClassroomRecording();
 const current=session?.draft;
 const continuing=[...(current&&canContinueRecording(current)?[current]:[]),...local.filter(d=>canContinueRecording(d)&&d.id!==current?.id)];
 const actions:LearningAction[]=[...continuing.map(r=>({id:'recording:'+r.id,title:r.title,reason:'',href:`/classroom?recover=${r.id}`,cta:'继续录音',type:'note' as const,priority:0,updatedAt:r.lastActiveAt??r.createdAt})),...(snapshot?.learningActions??[])];
 if(recent?.kind==='bank'&&library.learnerId&&library.learnerId===snapshot?.learnerId)try{const progress=JSON.parse(localStorage.getItem(bankProgressKey(library.learnerId,recent.id))??'null'),href=recentDestination(recent);if(href&&!progress?.completed)actions.push({id:'bank:'+recent.id,title:recent.title,reason:`${progress?.position?`上次做到第 ${progress.position.index+1} 题 · `:''}进度保存在本机`,href,cta:'继续练习',type:'practice',priority:0,updatedAt:new Date(recent.openedAt).toISOString()});}catch{/* A damaged optional recent record does not hide server learning records. */}
 const pendingLocal=local.filter(r=>!canContinueRecording(r));
 const next=rankActions(actions,snapshot?.continuity??[]).sort((a,b)=>Number(b.id.startsWith('recording:'))-Number(a.id.startsWith('recording:'))),focused=next.find(action=>action.id===focusedId)??next[0],recoveries=(snapshot?.recoveryItems??[]).filter(a=>!local.some(r=>a.href.includes(r.id)));
 const starter=previewStarter||canShowStarterHome({enabled:starterEnabled,learnerId:snapshot?.learnerId,eligible:snapshot?.starterEligible,active,hasCourses:!!snapshot?.items.length,hasActions:!!next.length||!!recoveries.length,libraryLearnerId:library.learnerId,libraryReady:!library.loading,libraryHasContent:!!library.items.length||!!library.banks.length,hasRecent:!!recent,localLearnerId:localRead.learnerId,localReady:localRead.ready,hasLocalHistory:localRead.hasHistory,failed:!!error||!!library.error||!!localRead.error});
 const waiting=starterEnabled&&!starter&&!active&&!error&&!library.error&&!localRead.error&&(!snapshot||library.loading||!localRead.ready);
 return <main className={cn("v2-page v2-home",starter&&"is-starter")} aria-label={uiText("今日学习")}>
  {starter?<StarterHome learnerId={snapshot?.learnerId} preview={previewStarter}/>:<HomeLearningIntro active={active||starterEnabled}/>}
  {waiting&&<LoadingState label={uiText("正在读取学习记录…")}/>}
  {error&&<div className="v2-recovery"><CourseError message={uiText.error(error)}/><Button variant="outline" onClick={reload}>{uiText("重新加载")}</Button></div>}
  {!error&&library.error&&<div className="v2-recovery"><CourseError message={library.error}/><Button variant="outline" onClick={library.reload}>{uiText("重新加载")}</Button></div>}
  {localRead.error&&<div className="v2-recovery"><CourseError message={localRead.error}/><Button variant="outline" onClick={()=>setLocalRevision(value=>value+1)}>{uiText("重试读取录音")}</Button></div>}
  <HomeLearningActions actions={previewStarter?[]:next} learnerId={snapshot?.learnerId} onSelect={setFocusedId}><HomeLearningAssistant learnerId={snapshot?.learnerId} target={previewStarter?undefined:focused?.target} title={previewStarter?undefined:focused?.title}/></HomeLearningActions>
  {!previewStarter&&(pendingLocal.length>0||recoveries.length>0)&&<section className="learning-home-tasks home-sync-notice" aria-label={uiText("录音待同步")}><h2>{uiText("录音待同步")}</h2><div className="home-sync-list">{pendingLocal.map(r=><Link key={r.id} className="v2-resume-row" href={`/classroom?recover=${r.id}`}><Mic/><div><h3>{r.title}</h3><p>{uiText("录音保存在这台设备，继续同步并整理")}</p></div><ArrowRight/></Link>)}{recoveries.map(a=><Link key={a.id} className="v2-resume-row" href={a.href}><Mic/><div><h3>{a.title}</h3><p>{a.reason}</p></div><ArrowRight/></Link>)}</div></section>}
 </main>;
}
