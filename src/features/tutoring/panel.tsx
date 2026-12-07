'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import React,{useMemo} from 'react';
import {ExplicitTutorEntry} from './explicit-entry';
import {UnifiedTutorPanel,type TutorAdapter} from './unified-panel';
function ActiveTutorPanel({learnerId,attemptId,questionVersionId,answered,pending,onHintCount,userChoice,startOnOpen=false,onViewSource}:{learnerId:string;attemptId:string;questionVersionId:string;answered:boolean;pending:boolean;onHintCount(count:number):void;startOnOpen?:boolean;userChoice?:string[];onViewSource?:()=>void}){
 const adapter=useMemo<TutorAdapter>(()=>{
  async function call(init?:RequestInit){const res=await fetch(`/api/v1/learning-assist${init?'':`?questionVersionId=${questionVersionId}&attemptId=${attemptId}`}`,{credentials:'same-origin',cache:'no-store',...(init?.method==='POST'?{keepalive:true}:{}),...init,headers:{'content-type':'application/json','x-expected-learner-id':learnerId,...init?.headers}});const body=await res.json();if(!res.ok)throw Object.assign(new Error(body.error?.message??'本次辅导未完成，请重试。'),{code:body.error?.code});return body.data;}
  return {key:`material:${learnerId}:${attemptId}:${questionVersionId}`,read:async()=> (await call()).items,generate:async(action,key)=>{await call({method:'POST',headers:{'idempotency-key':key},body:JSON.stringify({questionVersionId,attemptId,...action})});},answer:async(id,answer)=>{await call({method:'PATCH',body:JSON.stringify({id,answer})});}};
 },[learnerId,attemptId,questionVersionId]);
 return <UnifiedTutorPanel startOnOpen={startOnOpen} key={adapter.key} adapter={adapter} answered={answered} pending={pending} onHintCount={onHintCount} userChoice={userChoice} onViewSource={onViewSource}/>;
}

export function TutorPanel(props:React.ComponentProps<typeof ActiveTutorPanel>){
 return <ExplicitTutorEntry scope={JSON.stringify([props.learnerId,props.attemptId,props.questionVersionId])} key={JSON.stringify([props.learnerId,props.attemptId,props.questionVersionId])} pending={props.pending} answered={props.answered}>{startOnOpen=><ActiveTutorPanel {...props} startOnOpen={startOnOpen}/>}</ExplicitTutorEntry>;
}
