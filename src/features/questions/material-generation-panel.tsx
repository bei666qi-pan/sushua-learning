'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {AiButtonLabel} from '@/components/ui/ai-activity';
import {createSubmissions} from '../generation/submissions';
import {retryInitialization} from '../generation/retry-initialization';
import {DifficultySelect} from '../generation/difficulty-select';
import type {GenerationDifficulty} from '../generation/difficulty';
import {AiDegradedState} from '@/components/study/ai-degraded-state';
import {QueueNotice} from '@/components/study/queue-notice';
import {isJobWaitingForCapacity} from '@/features/capacity/job-status';
import {AiWaiting} from '@/components/ai-waiting';
import React,{useEffect,useRef,useState} from 'react';
import {GeneratedLearningResult} from '../generation/generated-learning-result';
import {requestMaterialQuestions} from './material-generation-client';
import {ensureSiteAiConsent,readSiteAiStatus} from '../ai/site-consent-browser';
import {createMaterialQuestionPendingStore,type MaterialQuestionPending} from './material-question-pending';

const submissions=createSubmissions<{count:number;difficulty?:GenerationDifficulty;key:string},MaterialQuestionPending>();

export function MaterialGenerationPanel(props:{workspaceId:string;documentVersionId:string}){
 return <MaterialQuestionSession key={`${props.workspaceId}:${props.documentVersionId}`} {...props}/>;
}
function MaterialQuestionSession({workspaceId,documentVersionId}:{workspaceId:string;documentVersionId:string}){
 const uiText = useUiText();

 const [degraded,setDegraded]=useState<string|undefined>(undefined),[queued,setQueued]=useState(false);
 const [difficulty,setDifficulty]=useState<GenerationDifficulty>(3);
 const [count,setCount]=useState(5),[busy,setBusy]=useState(false),[job,setJob]=useState(''),[message,setMessage]=useState(''),[versions,setVersions]=useState<string[]>([]);
 const [pending,setPending]=useState<MaterialQuestionPending|null>(null),[ready,setReady]=useState(false),[terminal,setTerminal]=useState(false),[refresh,setRefresh]=useState(0);
 const key=useRef(''),learner=useRef(''),active=useRef(false),lifecycle=useRef<AbortController|null>(null);
 const [recoveryRun,setRecoveryRun]=useState(0),[recoveryFailed,setRecoveryFailed]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();lifecycle.current=controller;
  void (async()=>{try{
   const status=await retryInitialization(()=>readSiteAiStatus(controller.signal),controller.signal);if(controller.signal.aborted)return;learner.current=status.learnerId;
   const running=submissions.get(`${status.learnerId}:${workspaceId}:${documentVersionId}`);
   if(running){
    setBusy(true);setCount(running.intent.count);setDifficulty(running.intent.difficulty??3);setReady(true);setMessage('正在准备生成任务…');
    try{await running.promise;}catch{if(!controller.signal.aborted){setBusy(false);setMessage('暂未确认请求，请核对上次请求。');}}
    if(controller.signal.aborted)return;
   }
   const saved=createMaterialQuestionPendingStore(localStorage).read({workspaceId,documentVersionId,learnerId:status.learnerId});
   if(saved){key.current=saved.key;setPending(saved);setCount(saved.count);setDifficulty(saved.difficulty??3);
    if(saved.jobId){setJob(saved.jobId);setBusy(true);}else setMessage('已恢复上次进度，请继续查看结果。');}
   setReady(true);
  }catch{if(!controller.signal.aborted){setRecoveryFailed(true);setMessage('暂时无法恢复学习身份或任务记录，请检查连接和浏览器存储后重试。');}}})();
  return()=>controller.abort();
 },[workspaceId,documentVersionId,recoveryRun]);
 useEffect(()=>{
  if(!job)return;const abort=new AbortController();let timer:ReturnType<typeof setTimeout>;
  async function check(){try{
   const response=await fetch(`/api/v1/jobs/${encodeURIComponent(job)}`,{signal:abort.signal,cache:'no-store',credentials:'same-origin',headers:{'x-sushua-learner-id':learner.current}});
   if(!response.ok)throw new Error();
   const {data}=await response.json();if(abort.signal.aborted)return;
   setQueued(isJobWaitingForCapacity(data?.state,data?.progress));setDegraded(['failed','dead_lettered','cancelled'].includes(data?.state)?data.error_code??'unavailable':undefined);
   const completed=data?.checkpoint?.questionVersionIds;if(Array.isArray(completed)&&completed.length&&completed.every(uuid))setVersions(completed);
   if(['succeeded','partially_succeeded'].includes(data?.state)){
    const ids=data.checkpoint?.questionVersionIds;
    if(!Array.isArray(ids)||!ids.length||!ids.every(uuid))throw new Error();
    setVersions(ids);setMessage(data.state==='partially_succeeded'?'已根据资料生成部分题目，可直接确认后刷题。':'题目已生成，可以开始学习。');setBusy(false);return;
   }
   if(['failed','cancelled','dead_lettered'].includes(data?.state)){
    setTerminal(true);setMessage(data.error_code==='insufficient_grounding'?'资料不足以生成题目，请补充资料后再试。':'本次生成未完成，可以重新生成。');setBusy(false);return;
   }
   if(!['queued','running','cancel_requested'].includes(data?.state))throw new Error();
   setMessage(data.state==='queued'?'正在准备':'AI 正在依据资料生成并检查题目…');timer=setTimeout(()=>void check(),2000);
  }catch{if(!abort.signal.aborted){setQueued(false);setMessage('状态暂时无法读取，请点击重新读取。');setBusy(false);}}}
  void check();return()=>{abort.abort();clearTimeout(timer);};
 },[job,refresh]);
 async function generate(){
  if(active.current||!ready)return;active.current=true;setBusy(true);setMessage('正在准备生成任务…');key.current ||= crypto.randomUUID();
  const viewSignal=lifecycle.current?.signal,scope={workspaceId,documentVersionId,learnerId:learner.current};
  const store=createMaterialQuestionPendingStore(localStorage),settings={count,difficulty:pending?pending.difficulty:difficulty,key:key.current};
  try{
   const submission=submissions.start(`${scope.learnerId}:${workspaceId}:${documentVersionId}`,settings,async signal=>{
    const authorizedLearner=await ensureSiteAiConsent();signal.throwIfAborted();
    if(authorizedLearner!==scope.learnerId)throw new Error('学习身份已变化，请刷新后重试。');
    const saved=store.prepare(scope,settings);
    const accepted=saved.jobId??await requestMaterialQuestions({...scope,count:saved.count,difficulty:saved.difficulty,key:saved.key,signal});
    return store.accept(scope,saved.key,accepted);
   });
   const saved=await submission.promise;if(viewSignal?.aborted)return;
   setPending(saved);key.current=saved.key;setJob(saved.jobId!);
  }catch(error){if(!viewSignal?.aborted){
   try{const saved=store.read(scope);if(saved){setPending(saved);key.current=saved.key;}}catch{/* Preserve the original request key. */}
   setMessage(error instanceof Error&&/[\u4e00-\u9fff]/.test(error.message)?error.message:'暂时无法保存或确认请求，请保留原请求并重试。');setBusy(false);
  }}finally{active.current=false;}
 }
 function retry(){
  if((!terminal&&versions.length===0)||busy)return;
  try{createMaterialQuestionPendingStore(localStorage).clear({workspaceId,documentVersionId,learnerId:learner.current},job);
   key.current='';setPending(null);setJob('');setDegraded(undefined);setQueued(false);setCount(Math.max(1,count-versions.length));setTerminal(false);setVersions([]);setMessage('可以调整题数和难度，然后重新生成。已生成的题目仍保留在当前学习内容中。');
  }catch{setMessage('无法更新本地任务记录，请检查浏览器存储后重试。');}
 }
 return <section className="mt-4 border-t border-line pt-4" aria-label={uiText("资料生成练习题")}>
  <h4 className="font-medium">{uiText("把资料变成练习题")}</h4><p className="mt-2 text-xs text-ink-soft">{uiText("根据资料出题，一键确认后开始练习。")}</p>

  {!ready&&<p role="status" className="mt-3 text-sm">{recoveryFailed?uiText("连接未恢复，资料和任务记录会保留。"):uiText("正在连接并恢复任务记录…")}</p>}
  {recoveryFailed&&<button type="button" className="mt-2 min-h-11 text-sm text-pine underline" onClick={()=>{setRecoveryFailed(false);setMessage('');setRecoveryRun(v=>v+1);}}>{uiText("重新连接")}</button>}
  {versions.length===0&&<>
  <DifficultySelect value={difficulty} disabled={!ready||busy||!!pending||!!job} onChange={value=>{setDifficulty(value);key.current='';}}/>
  <label className="mt-3 block text-sm">{uiText("期望题数")}<input type="number" min={1} max={50} value={count} disabled={!ready||busy||!!pending||!!job} onChange={e=>{setCount(Number(e.target.value));key.current='';}} className="ml-2 w-16 rounded border border-line bg-card p-1"/></label>
  </>}
  {!job&&<button type="button" disabled={!ready||busy||!Number.isInteger(count)||count<1||count>50} onClick={()=>void generate()} className="mt-3 min-h-11 rounded-lg bg-pine px-4 text-sm text-white disabled:opacity-50"><AiButtonLabel busy={busy} label={pending?uiText("核对上次请求"):uiText("生成练习题")}/></button>}
  {degraded?<AiDegradedState code={degraded}/>:queued?<QueueNotice/>:busy?<AiWaiting compact={versions.length>0} label={message||uiText("正在处理")}/>:message&&<p role="status" className="mt-3 text-sm">{message}</p>}
  {job&&!busy&&versions.length===0&&(terminal?<button type="button" onClick={retry} className="mt-2 min-h-11 text-sm text-pine underline">{uiText("重新生成")}</button>:<button type="button" onClick={()=>{setBusy(true);setRefresh(v=>v+1);}} className="mt-2 min-h-11 text-sm text-pine underline">{uiText("重新读取状态")}</button>)}
  {versions.length>0&&<GeneratedLearningResult key={job} kind="questions" workspaceId={workspaceId} learnerId={learner.current} jobId={job} versionIds={versions} onRegenerate={retry}/>}

 </section>;
}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);}
