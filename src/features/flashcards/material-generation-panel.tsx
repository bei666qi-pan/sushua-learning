'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {AiButtonLabel} from '@/components/ui/ai-activity';
import {createSubmissions} from '../generation/submissions';
import {retryInitialization} from '../generation/retry-initialization';
import {DifficultySelect} from '../generation/difficulty-select';
import type {GenerationDifficulty} from '../generation/difficulty';
import {GeneratedLearningResult} from '../generation/generated-learning-result';
import {AiDegradedState} from '@/components/study/ai-degraded-state';
import {QueueNotice} from '@/components/study/queue-notice';
import {isJobWaitingForCapacity} from '@/features/capacity/job-status';
import {AiWaiting} from '@/components/ai-waiting';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {readDecks,createDeck} from './deck-client';
import {requestMaterialFlashcards} from './material-generation-client';
import {ensureSiteAiConsent} from '../ai/site-consent-browser';
import {createMaterialCardPendingStore,type MaterialCardPending} from './material-card-pending';
import {notifyReviewChanged} from './review-events';
import {Button} from '@/components/ui/button';
import {Sparkles} from 'lucide-react';
import {GenerationCountField} from '../generation/count-field';
import {useRequestedGeneration} from '../generation/use-requested-generation';

const submissions=createSubmissions<{count:number;difficulty?:GenerationDifficulty;key:string},MaterialCardPending>();

type AcceptedJob={id:string;learnerId:string};
export function MaterialFlashcardPanel({workspaceId,documentVersionId,compact=false,acceptedJob,onStartReview,startRequested=false}:{workspaceId:string;documentVersionId:string;compact?:boolean;startRequested?:boolean;acceptedJob?:AcceptedJob;onStartReview?:()=>void}){
 const [round,setRound]=useState(0);
 const receivedId=round?undefined:acceptedJob?.id,receivedLearner=round?undefined:acceptedJob?.learnerId;
 const receipt=useMemo(()=>receivedId&&receivedLearner?{id:receivedId,learnerId:receivedLearner}:undefined,[receivedId,receivedLearner]);
 return <MaterialFlashcardSession key={`${workspaceId}:${documentVersionId}:${receivedId??'new'}:${round}`} workspaceId={workspaceId} documentVersionId={documentVersionId} compact={compact} startRequested={startRequested} acceptedJob={receipt} onStartReview={onStartReview} onRegenerate={()=>setRound(value=>value+1)}/>;
}
function MaterialFlashcardSession({workspaceId,documentVersionId,compact,acceptedJob,onStartReview,onRegenerate,startRequested}:{workspaceId:string;documentVersionId:string;compact:boolean;startRequested:boolean;acceptedJob?:AcceptedJob;onStartReview?:()=>void;onRegenerate:()=>void}){
 const uiText = useUiText();

 const [degraded,setDegraded]=useState<string|undefined>(undefined),[queued,setQueued]=useState(false),[partial,setPartial]=useState(false);
 const [difficulty,setDifficulty]=useState<GenerationDifficulty>(3);
 const [count,setCount]=useState(5),[busy,setBusy]=useState(!!acceptedJob),[message,setMessage]=useState('');
 const [job,setJob]=useState(acceptedJob?.id??''),[versions,setVersions]=useState<string[]>([]),[refresh,setRefresh]=useState(0);
 const [ready,setReady]=useState(false),[pending,setPending]=useState<MaterialCardPending|null>(null);
 const learner=useRef('');
 const key=useRef(''),deck=useRef<{id:string;learnerId:string}|undefined>(undefined),active=useRef(false);
 const lifecycle=useRef<AbortController|null>(null);
 const [recoveryRun,setRecoveryRun]=useState(0),[recoveryFailed,setRecoveryFailed]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();lifecycle.current=controller;
  if(acceptedJob)return()=>controller.abort();
  void (async()=>{try{
   const existing=await retryInitialization(()=>readDecks({workspaceId,limit:1,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])}),controller.signal);
   if(controller.signal.aborted)return;
   learner.current=existing.learnerId;
   const running=submissions.get(`${existing.learnerId}:${workspaceId}:${documentVersionId}`);
   if(running){
    setBusy(true);setCount(running.intent.count);setDifficulty(running.intent.difficulty??3);setReady(true);setMessage('正在准备资料闪卡…');
    try{await running.promise;}catch{if(!controller.signal.aborted){setBusy(false);setMessage('暂未确认请求，请核对上次请求。');}}
    if(controller.signal.aborted)return;
   }
   const saved=createMaterialCardPendingStore(localStorage).read({workspaceId,documentVersionId,learnerId:existing.learnerId});
   if(saved){setPending(saved);setCount(saved.count);setDifficulty(saved.difficulty??3);key.current=saved.key;deck.current={id:saved.deckId,learnerId:saved.learnerId};
    if(saved.jobId){setJob(saved.jobId);setBusy(true);}else setMessage('已恢复上次进度，请继续查看结果。');}
   setReady(true);
  }catch{if(!controller.signal.aborted){setRecoveryFailed(true);setMessage('暂时无法恢复学习身份或任务记录，请检查连接和浏览器存储后重试。');}}})();
  return()=>controller.abort();
 },[workspaceId,documentVersionId,recoveryRun,acceptedJob]);
 useEffect(()=>{
  if(!job)return;const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
  async function poll(){try{
   const response=await fetch(`/api/v1/jobs/${job}`,{credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:acceptedJob?{'x-sushua-learner-id':acceptedJob.learnerId}:deck.current?{'x-sushua-learner-id':deck.current.learnerId}:{}});
   if(!response.ok)throw new Error();const body=await response.json(),data=body.data;if(controller.signal.aborted)return;
   if(acceptedJob&&(data?.id!==acceptedJob.id||data.workspace_id!==workspaceId||data.type!=='flashcards.generate'))throw new Error();
   setQueued(isJobWaitingForCapacity(data?.state,data?.progress));setDegraded(['failed','dead_lettered','cancelled'].includes(data?.state)?data.error_code??'unavailable':undefined);
   if(['succeeded','partially_succeeded'].includes(data?.state)){
    const ids=data.checkpoint?.cardVersionIds;
    if(!Array.isArray(ids)||!ids.length||!ids.every(uuid))throw new Error();
    setVersions(ids);setPartial(data.state==='partially_succeeded');setMessage('');setBusy(false);notifyReviewChanged(workspaceId);return;
   }
   if(['failed','dead_lettered','cancelled'].includes(data?.state)){setMessage('本次生成未完成。可查看任务状态，资料不会丢失。');setBusy(false);return;}
   if(!['queued','running','cancel_requested'].includes(data?.state))throw new Error();
   setMessage(data.state==='queued'?'正在准备':'AI 正在依据资料制作闪卡…');timer=setTimeout(()=>void poll(),2000);
  }catch{if(!controller.signal.aborted){setQueued(false);setMessage('暂时无法读取任务状态，请重新读取。');setBusy(false);}}}
  void poll();return()=>{controller.abort();clearTimeout(timer);};
 },[job,refresh,workspaceId,acceptedJob]);
 async function generate(){
  if(active.current||!ready)return;active.current=true;setBusy(true);setMessage('正在准备资料闪卡…');key.current ||= crypto.randomUUID();
  const viewSignal=lifecycle.current?.signal,scope={workspaceId,documentVersionId,learnerId:learner.current};
  const store=createMaterialCardPendingStore(localStorage),previousDeck=deck.current;
  const settings={count,difficulty:pending?pending.difficulty:difficulty,key:key.current};
  function restore(saved:MaterialCardPending){setPending(saved);key.current=saved.key;deck.current={id:saved.deckId,learnerId:saved.learnerId};}
  try{
   const submission=submissions.start(`${scope.learnerId}:${workspaceId}:${documentVersionId}`,settings,async signal=>{
    const authorizedLearner=await ensureSiteAiConsent();signal.throwIfAborted();
    if(authorizedLearner!==scope.learnerId)throw new Error('学习身份已变化，请刷新后重试。');
    let target=previousDeck;
    if(!target){
     const existing=await readDecks({workspaceId,limit:100,signal});
     if(existing.learnerId!==authorizedLearner)throw new Error('学习身份已变化，请刷新后重试。');
     const title=`资料闪卡 ${documentVersionId.slice(-8)}`;
     const found=existing.items.find(d=>d.title===title);
     const created=found??(await createDeck({workspaceId,learnerId:authorizedLearner,title,clientKey:`material-deck:${documentVersionId}`,signal})).deck;
     target={id:created.id,learnerId:authorizedLearner};
    }
    signal.throwIfAborted();
    const saved=store.prepare(scope,{deckId:target.id,...settings});
    const accepted=saved.jobId??await requestMaterialFlashcards({...scope,deckId:saved.deckId,count:saved.count,difficulty:saved.difficulty,key:saved.key,signal});
    return store.accept(scope,saved.key,accepted);
   });
   const saved=await submission.promise;
   if(viewSignal?.aborted)return;
   restore(saved);setJob(saved.jobId!);
  }catch(error){if(!viewSignal?.aborted){
   try{const saved=store.read(scope);if(saved)restore(saved);}catch{/* Keep the original request key when storage is unavailable. */}
   setMessage(error instanceof Error&&/[\u4e00-\u9fff]/.test(error.message)?error.message:'暂时无法保存或确认请求，请保留当前请求并重试。');setBusy(false);
  }}finally{active.current=false;}
 }
 function restart(){
  if(busy||!versions.length)return;
  try{const owner=acceptedJob?.learnerId??learner.current,scope={workspaceId,documentVersionId,learnerId:owner};const store=createMaterialCardPendingStore(localStorage),saved=store.read(scope);if(saved)store.retireConfirmed(scope,saved.key,job);onRegenerate();}
  catch{setMessage('另一处任务尚未确认，请先核对原任务。');}
 }
 useRequestedGeneration(startRequested,ready,busy||!!pending||!!job,generate);
 const settingsLocked=!ready||busy||!!pending||!!job;
 return <section className={compact?'review-generation-fields':'mt-4 border-t border-line pt-4'} aria-label={uiText("资料生成闪卡")}>
  {!compact&&<h4 className="font-medium">{uiText("生成闪卡")}</h4>}

  {!acceptedJob&&!ready&&<p role="status" className="mt-3 text-sm">{recoveryFailed?uiText("连接未恢复，资料和任务记录会保留。"):uiText("正在读取闪卡…")}</p>}
  {recoveryFailed&&<button type="button" className="mt-2 min-h-11 text-sm text-pine underline" onClick={()=>{setRecoveryFailed(false);setMessage('');setRecoveryRun(v=>v+1);}}>{uiText("重新连接")}</button>}
  {!acceptedJob&&!job&&versions.length===0&&<div className="material-card-controls">
  <DifficultySelect value={difficulty} compact={compact} disabled={settingsLocked} onChange={value=>{setDifficulty(value);key.current='';}}/>
  <GenerationCountField label={uiText("卡片数量")} value={count} disabled={settingsLocked} onChange={value=>{setCount(value);key.current='';}}/>
  </div>}
  {!job?<Button className="material-card-submit" disabled={!ready||busy||!Number.isInteger(count)||count<1||count>50} onClick={()=>void generate()}><Sparkles data-icon="inline-start"/><AiButtonLabel busy={busy||(startRequested&&!ready)} label={pending?uiText("核对上次请求"):uiText("生成闪卡")}/></Button>:null}
  {(degraded||queued||(busy&&job)||(!busy&&message))&&<div className={busy&&job&&!versions.length?'learning-generation-progress':undefined}>{degraded?<AiDegradedState code={degraded}/>:queued?<QueueNotice/>:busy?<AiWaiting compact={versions.length>0} label={message||uiText("正在制作闪卡…")}/>:message?<p role="status" className="mt-3 text-sm">{message}</p>:null}</div>}
  {job&&!busy&&!versions.length?<button className="mt-2 min-h-11 text-pine underline" onClick={()=>{setBusy(true);setRefresh(v=>v+1);}}>{uiText("重新读取状态")}</button>:null}
  {versions.length>0&&(acceptedJob||deck.current)&&<GeneratedLearningResult key={job} kind="flashcards" workspaceId={workspaceId} learnerId={acceptedJob?.learnerId??deck.current!.learnerId} jobId={job} versionIds={versions} partial={partial} onStartReview={onStartReview} onRegenerate={restart}/>}

 </section>;
}
function uuid(v:unknown):v is string{return typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);}
