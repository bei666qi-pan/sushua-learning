'use client';
import {useUiText} from '@/i18n/text';
import {LocalizedLoading} from '@/i18n/loading-text';

import {ReadingControlsContext} from '../courses/reading-navigation';
import {observePreparation} from './preparation-observer';
import React,{useCallback,useEffect,useState} from 'react';
import dynamic from 'next/dynamic';
import {LearningToolbarContext} from './learning-toolbar';
import {PracticePanel} from '../quiz/practice-panel';
import {HomeTeacher} from '../tutoring/home-teacher';
import {StudyBackLink} from '@/components/study/app-shell';
import {useStudyLibrary} from '../workspace/use-study-library';
import {needsParseRetry,retryPreparation} from './retry';
import {generationOutcomeReason,PreparationGenerating,EmptyOriginalResult} from './preparation-result';
import {AiDegradedState} from '@/components/study/ai-degraded-state';
import {WorkspacePublicationPanel} from '../public-banks/workspace-publication-panel';
import type {PreparationView} from './preparation';
import {ContinueGeneration,LEARNING_UPDATED,managementHref} from './continue-generation';
const SourceReader=dynamic(()=>import('../courses/legacy-document-reading').then(m=>m.LegacyDocumentReading),{loading:()=> <LocalizedLoading text="正在打开原资料…"/>});
export function LearningWorkspace({workspaceId,documentVersionId,initialView='practice',attemptId}:{workspaceId:string;documentVersionId?:string;initialView?:'practice'|'source';attemptId?:string}){
 const uiText = useUiText();

 const [view,setView]=useState(initialView),[sourceLoaded,setSourceLoaded]=useState(initialView==='source'),[data,setData]=useState<PreparationView>(),[error,setError]=useState(''),[loaded,setLoaded]=useState(false),[reload,setReload]=useState(0);
 const [retrying,setRetrying]=useState(false),[sharing,setSharing]=useState(false);
 const [readingToolbar,setReadingToolbar]=useState<HTMLDivElement|null>(null);
 const [toolbar,setToolbar]=useState<HTMLDivElement|null>(null);
 const {items}=useStudyLibrary(true);const [practiceCount,setPracticeCount]=useState<number>();const [practiceCompleted,setPracticeCompleted]=useState(false);const [excludedCount,setExcludedCount]=useState(0);
 const updatePracticeCount=useCallback((count:number,excluded=0)=>{setPracticeCount(count);setExcludedCount(excluded);},[]);
 useEffect(()=>observePreparation(workspaceId,documentVersionId,next=>{setData(next);setError('');setLoaded(true);},cause=>{setLoaded(true);if(!(cause&&typeof cause==='object'&&'status'in cause&&cause.status===404))setError(cause instanceof Error?cause.message:'暂时无法读取学习状态');}),[workspaceId,documentVersionId,reload]);
 useEffect(()=>{const refresh=()=>setReload(n=>n+1);window.addEventListener(LEARNING_UPDATED,refresh);return()=>window.removeEventListener(LEARNING_UPDATED,refresh);},[]);
 async function retry(){if(retrying||!data)return;setRetrying(true);setError('');try{
  const recovery=await retryPreparation({workspaceId,documentVersionId:data.documentVersionId,parseFailed:needsParseRetry(data),assetId:data.assetId,preparation:{documentKind:data.documentKind==='questions'?'questions':'material',intent:data.generationIntent,difficulty:data.difficulty,strategy:data.generationStrategy,...(data.documentKind!=='questions'&&data.requestedCount!=null?{count:data.requestedCount}:{})}});
  if(recovery&&recovery.documentVersionId!==data.documentVersionId){window.location.assign(`/learn/${workspaceId}?document=${encodeURIComponent(recovery.documentVersionId)}`);return;}
  window.dispatchEvent(new window.Event(LEARNING_UPDATED));
 }catch(cause){setError(cause instanceof Error?cause.message:'暂时无法继续处理');}finally{setRetrying(false);}}
 const outcomeReason=generationOutcomeReason(data?.errorCode,data?.readyCount);
 const document=documentVersionId??data?.documentVersionId;const working=data&&['waiting','running'].includes(data.state);
 function switchView(next:'practice'|'source'){setView(next);if(next==='source')setSourceLoaded(true);const url=new URL(window.location.href);url.searchParams.set('view',next);if(document)url.searchParams.set('document',document);window.history.replaceState(null,'',url);}
 const href=typeof window!=='undefined'?`${window.location.pathname}${window.location.search}`:`/learn/${workspaceId}`;
 return <ReadingControlsContext.Provider value={readingToolbar}><LearningToolbarContext.Provider value={toolbar}><main className="study-shell learning-workspace"><header className="learning-heading"><StudyBackLink>{uiText("返回资料")}</StudyBackLink><h1>{data?.title??items.find(i=>i.id===workspaceId)?.title??uiText("资料学习")}</h1><div className="ml-auto" ref={setToolbar} hidden={view!=='practice'}/><div className="reading-header-slot" ref={setReadingToolbar} hidden={view!=='source'}/></header>
  <div className="learning-viewbar"><div role="tablist" aria-label={uiText("学习方式")} onKeyDown={e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const next=e.key==='Home'?'practice':e.key==='End'?'source':view==='practice'?'source':'practice';if(next==='source'&&!document)return;switchView(next);globalThis.document.getElementById(`${next}-tab`)?.focus();}}}><button id="practice-tab" role="tab" tabIndex={view==='practice'?0:-1} aria-selected={view==='practice'} aria-controls="practice-panel" onClick={()=>switchView('practice')}>{uiText("刷题")}</button><button id="source-tab" role="tab" tabIndex={view==='source'?0:-1} aria-selected={view==='source'} aria-controls="source-panel" disabled={!document} onClick={()=>switchView('source')}>{uiText("原资料")}</button></div><div className="learning-toolbar-actions"><button className="study-text-link min-h-11" onClick={()=>setSharing(true)}>{uiText("分享与公开")}</button><HomeTeacher/></div></div>
  {working&&<PreparationGenerating value={data} compact/>}
  {data?.isContinuation&&!working&&<p className="learning-background-status" role="status">{uiText("本次新增")}{data.roundReadyCount??0} {uiText("道题。")}{data.state==='partial'?(generationOutcomeReason(data.errorCode)?.kind==='content'?uiText("资料内容不足以继续出题，已有题目可以正常练习。"):generationOutcomeReason(data.errorCode)?.detail??uiText("已有题目可以正常练习。")):uiText("已加入练习。")}</p>}
  {data?.errorCode==='original_questions_not_found'&&<EmptyOriginalResult value={data} onPurposeChanged={next=>{setData(next);setReload(n=>n+1);}}/>}
  {data&&data.errorCode!=='original_questions_not_found'&&data.readyCount===0&&['partial','paused','failed'].includes(data.state)&&<section className="learning-background-status" aria-label={uiText("未完成的资料处理")}>
   <AiDegradedState title={outcomeReason?.title} detail={outcomeReason?.detail} code={data.errorCode??undefined}>{outcomeReason?.kind!=='content'&&outcomeReason?.kind!=='safety'&&<button className="study-text-link min-h-11" disabled={retrying} onClick={()=>void retry()}>{retrying?uiText("正在恢复…"):needsParseRetry(data)?uiText("重新解析资料"):uiText("重试未完成内容")}</button>}</AiDegradedState>
  </section>}
  {sharing&&<WorkspacePublicationPanel workspaceId={workspaceId} title={data?.title??uiText("我的资料")} onClose={()=>setSharing(false)}/>}
  {data&&practiceCount!==undefined&&data.readyCount>practiceCount+excludedCount&&<p className="learning-background-status" role="status">{practiceCompleted?uiText("新题已准备好。"):uiText("新增 {v0} 道题已准备好，正在追加到练习。", {v0: String(data.readyCount-practiceCount-excludedCount)})}{practiceCompleted&&<a className="study-text-link" href={`/learn/${workspaceId}?document=${document}&fresh=1&newOnly=1`}>{uiText("练习新增题目")}</a>}</p>}
  {practiceCompleted&&data&&!working&&<ContinueGeneration value={data}/>}
  {error&&<p className="upload-inline-error" role="alert">{uiText.error(error)}<button className="study-text-link" onClick={()=>setReload(n=>n+1)}>{uiText("重新连接")}</button></p>}
  {!loaded&&<p role="status">{uiText("正在恢复学习进度…")}</p>}
  <div id="practice-panel" role="tabpanel" aria-labelledby="practice-tab" hidden={view!=='practice'}>{loaded&&<PracticePanel preparation={data??undefined} onCompletedChange={setPracticeCompleted} onQuestionCount={updatePracticeCount} active={view==='practice'} embedded autoStart workspaceId={workspaceId} documentVersionId={document} attemptId={attemptId} tutoringEnabled errorReflectionEnabled uploadsEnabled modeActions={data?.questionVersionIds.length&&document?<a className="study-text-link" href={managementHref(workspaceId,document,href)}>{uiText("题目管理")}</a>:undefined}/>}</div>
  <div id="source-panel" role="tabpanel" aria-labelledby="source-tab" hidden={view!=='source'}>{sourceLoaded&&document&&<SourceReader workspaceId={workspaceId} active={view==='source'} documentVersionId={document}/>}</div>
 </main></LearningToolbarContext.Provider></ReadingControlsContext.Provider>;
}
