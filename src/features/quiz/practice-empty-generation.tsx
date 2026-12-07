'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
import {ensureSiteAiConsent} from '../ai/site-consent-browser';
import {preparationRequest} from '../learning/client';
import {observePreparation} from '../learning/preparation-observer';
import type {PreparationView} from '../learning/preparation';
import {GenerationCountField} from '../generation/count-field';
import {DifficultySelect} from '../generation/difficulty-select';
import type {GenerationDifficulty} from '../generation/difficulty';
import {QuestionModeSelect} from '../learning/question-mode-select';
import type {QuestionMode} from '../learning/question-mode';
import {preparePracticeRequest,retirePracticeRequest} from './practice-generation-request';
import {PracticeEmptyFeedback} from './practice-empty-feedback';
import {AiDegradedState} from '@/components/study/ai-degraded-state';

type Entry={value?:PreparationView;missing?:boolean;error?:string};
export function PracticeEmptyGeneration({workspaceId,documentIds,uploadsEnabled,preparation,missingDocumentIds=[]}:{workspaceId:string;documentIds:string[];uploadsEnabled?:boolean;preparation?:PreparationView;missingDocumentIds?:readonly string[]}){
 const uiText = useUiText();

 const scope=JSON.stringify(documentIds),[entries,setEntries]=useState<Record<string,Entry>>({}),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirmation,setConfirmation]=useState(''),[revision,setRevision]=useState(0);
 const [count,setCount]=useState(10),[difficulty,setDifficulty]=useState<GenerationDifficulty>(3),[questionMode,setQuestionMode]=useState<QuestionMode>('auto'),[pendingRequest,setPendingRequest]=useState(false);
 const locked=useRef(false);
 useEffect(()=>{setEntries({});setError('');setConfirmation('');setCount(10);setDifficulty(3);setQuestionMode('auto');setPendingRequest(false);},[workspaceId,scope]);
 useEffect(()=>{const ids=JSON.parse(scope) as string[];const subscriptions=ids.map(id=>observePreparation(workspaceId,id,value=>setEntries(old=>({...old,[id]:{value}})),cause=>setEntries(old=>({...old,[id]:(cause as {status?:number})?.status===404?{missing:true}:{...old[id],error:'暂时无法读取资料状态，请重试。'}}))));return()=>subscriptions.forEach(stop=>stop());},[workspaceId,scope,revision]);
 const ids=JSON.parse(scope) as string[];
 const values=ids.map(id=>entries[id]?.value??(preparation?.documentVersionId===id?preparation:undefined));
 const working=values.some(value=>['waiting','running'].includes(value?.state??''));
 const preparingOnly=working&&values.every(value=>!value||value.generateQuestions===false||!['waiting','running'].includes(value.state));
 const checking=ids.some(id=>!entries[id]&&preparation?.documentVersionId!==id&&!missingDocumentIds.includes(id));
 const readError=ids.some(id=>entries[id]?.error);
 const failure=values.find(value=>value&&['failed','paused','partial'].includes(value.state)&&value.errorCode);
 const uncertain=values.some(value=>value?.canRetry===false||['question_generation_outcome_unknown','original_answers_outcome_unknown','model_outcome_unknown'].includes(value?.errorCode??''));
 const invalidCount=!Number.isInteger(count)||count<1||count>50;
 const retrying=values.some(value=>value&&value.generateQuestions!==false&&['failed','paused','partial'].includes(value.state));
 const settingsLocked=busy||checking||pendingRequest||retrying;
 async function start(){
  if(locked.current||checking||invalidCount)return;locked.current=true;setBusy(true);setError('');
  try{
   if(readError){setRevision(n=>n+1);return;}
   if(uncertain){let unresolved=false;for(const id of ids){const next=await preparationRequest(workspaceId,id);setEntries(old=>({...old,[id]:{value:next}}));unresolved||=next.canRetry===false||['question_generation_outcome_unknown','original_answers_outcome_unknown','model_outcome_unknown'].includes(next.errorCode??'');}setConfirmation(unresolved?'已核对，结果仍待确认。暂不重复提交。':'');return;}
   const learnerId=await ensureSiteAiConsent();
   const failures:string[]=[];
   for(const id of ids){
    const value=entries[id]?.value??(preparation?.documentVersionId===id?preparation:undefined);
    try{
     if(value&&['waiting','running'].includes(value.state))continue;
     let next:PreparationView;
     if(value&&value.generateQuestions!==false&&['failed','paused','partial'].includes(value.state)){if(!value.readable&&['scan','parse'].includes(value.failureStage??''))throw Error('资料暂未解析完成，请在资料页重新处理。');next=await preparationRequest(workspaceId,id,{documentVersionId:id,retry:true});}
     else if(value?.generateQuestions===false||value?.canContinue){
      const storageKey=`sushua:practice-generation:${learnerId}:${workspaceId}:${id}`,request=preparePracticeRequest(sessionStorage,storageKey,{count,difficulty,questionMode});
      setPendingRequest(true);setCount(request.settings.count);setDifficulty(request.settings.difficulty??3);setQuestionMode(request.settings.questionMode??'auto');
      next=await preparationRequest(workspaceId,id,{documentVersionId:id,continue:true,requestKey:request.key,intent:'count',...request.settings});
      retirePracticeRequest(sessionStorage,storageKey);setPendingRequest(false);
     }
     else if(!value){next=await preparationRequest(workspaceId,id,{documentVersionId:id,generateQuestions:true,intent:'count',count,difficulty,questionMode});}
     else {failures.push('这份资料暂时无法生成更多题目。');continue;}
     setEntries(old=>({...old,[id]:{value:next}}));
     if(['failed','paused','partial'].includes(next.state)&&!next.readyCount&&!next.errorCode)failures.push('这份资料暂未完成出题，请检查资料状态后重试。');
     window.dispatchEvent(new CustomEvent('sushua:learning-updated',{detail:{workspaceId,documentVersionId:id}}));
    }catch(cause){failures.push(cause instanceof Error?cause.message:'暂时无法生成题目，请重试。');}
   }
   if(failures.length)setError(failures[0]);
  }catch(cause){setError(cause instanceof Error?cause.message:'暂时无法生成题目，请重试。');}finally{locked.current=false;setBusy(false);}
 }
 return <><PracticeEmptyFeedback workspaceId={workspaceId} uploadsEnabled={uploadsEnabled} hasMaterials={ids.length>0} preparingOnly={preparingOnly} preparationState={working?'running':undefined} busy={busy||checking} busyLabel={uncertain?'正在核对…':undefined} startDisabled={invalidCount} startLabel={uncertain?'核对生成结果':pendingRequest?'核对上次请求':retrying?'继续生成':undefined} settings={ids.length>0&&!retrying&&!uncertain?<><QuestionModeSelect value={questionMode} disabled={settingsLocked} onChange={setQuestionMode}/><DifficultySelect compact value={difficulty} disabled={settingsLocked} onChange={setDifficulty}/><GenerationCountField label={uiText("题目数量")} value={count} disabled={settingsLocked} onChange={setCount}/></>:undefined} onStart={()=>void start()} error={error||(readError?'暂时无法读取资料状态，请点击重试。':undefined)}/>{failure&&!working&&!error&&<AiDegradedState code={failure.errorCode??undefined} detail={uncertain?confirmation||undefined:undefined} savedCount={failure.readyCount}/>}</>;
}
