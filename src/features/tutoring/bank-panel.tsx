'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';

import {LoadingState} from '@/components/ui/loading-state';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {ExplicitTutorEntry} from './explicit-entry';
import {UnifiedTutorPanel,type TutorAdapter,type TutorItem} from './unified-panel';
function ActiveBankTutorPanel({slug,questionId,roundId,answered,response,onHintCount,userChoice,pending=false,startOnOpen=false}:{slug:string;questionId:number;roundId:string;answered:boolean;response:string[];pending?:boolean;startOnOpen?:boolean;userChoice?:string[];onHintCount(count:number):void}){
 const uiText = useUiText();

 const [contextHash,setContextHash]=useState('');const [learner,setLearner]=useState(''),[error,setError]=useState(''),[retry,setRetry]=useState(0);const responseKey=JSON.stringify(response);
 const bootstrap=useRef<{key:string;items:TutorItem[]}|null>(null);
 const endpoint=`/api/banks/${encodeURIComponent(slug)}/learning-assist`;
 useEffect(()=>{const abort=new AbortController();const ownerKey=localStorage.getItem(`sushua:owner:${slug}`);void fetch(`${endpoint}?questionId=${questionId}&roundId=${roundId}`,{credentials:'same-origin',cache:'no-store',signal:abort.signal,headers:ownerKey?{'x-owner-key':ownerKey}:{}}).then(async res=>{const body=await res.json();if(!res.ok)throw Object.assign(new Error(body.error?.message??'AI 辅导暂不可用。'),{code:body.error?.code});if(!abort.signal.aborted){bootstrap.current={key:`bank:${body.data.learnerId}:${slug}:${questionId}:${roundId}:${body.data.contextHash??''}`,items:body.data.items};setLearner(body.data.learnerId);setContextHash(body.data.contextHash??'');setError('');}}).catch(e=>{if(!abort.signal.aborted)setError(e.message);});return()=>abort.abort();},[endpoint,questionId,roundId,slug,retry]);
 const adapter=useMemo<TutorAdapter>(()=>{
  async function call(init?:RequestInit){const ownerKey=localStorage.getItem(`sushua:owner:${slug}`);const res=await fetch(`${endpoint}${init?'':`?questionId=${questionId}&roundId=${roundId}`}`,{credentials:'same-origin',cache:'no-store',...(init?.method==='POST'?{keepalive:true}:{}),...init,headers:{'content-type':'application/json','x-expected-learner-id':learner,'x-expected-question-context':contextHash,...(ownerKey?{'x-owner-key':ownerKey}:{}),...init?.headers}});const body=await res.json();if(!res.ok)throw Object.assign(new Error(body.error?.message??'AI 辅导未完成，请重试。'),{code:body.error?.code});if(body.data.learnerId&&body.data.learnerId!==learner)throw Error('学习身份已变化，请刷新页面。');return body.data;}
  return {key:`bank:${learner}:${slug}:${questionId}:${roundId}:${contextHash}`,read:async()=>{const initial=bootstrap.current;if(initial?.key===`bank:${learner}:${slug}:${questionId}:${roundId}:${contextHash}`){bootstrap.current=null;return initial.items;}return (await call()).items;},generate:async(action,key)=>{const result=await call({method:'POST',headers:{'idempotency-key':key},body:JSON.stringify({questionId,roundId,...action,...(action.mode!=='hint'?{response:JSON.parse(responseKey)}:{})})});if(Array.isArray(result.items))bootstrap.current={key:`bank:${learner}:${slug}:${questionId}:${roundId}:${contextHash}`,items:result.items};},answer:async(id,answer)=>{await call({method:'PATCH',body:JSON.stringify({questionId,roundId,id,answer})});}};
 },[endpoint,learner,slug,questionId,roundId,responseKey,contextHash]);
 if(error)return <div className="mt-3 text-sm text-ink-soft" role="alert"><p>{uiText.error(error)}</p><button className="min-h-11 text-pine underline" onClick={()=>setRetry(n=>n+1)}>{uiText("重试 AI 辅导")}</button></div>;
 if(!learner)return <LoadingState label={uiText("正在读取辅导记录…")}/>;
 return <UnifiedTutorPanel startOnOpen={startOnOpen} key={adapter.key} adapter={adapter} answered={answered} pending={pending} onHintCount={onHintCount} userChoice={userChoice}/>;
}

export function BankTutorPanel(props:React.ComponentProps<typeof ActiveBankTutorPanel>){
 return <ExplicitTutorEntry scope={JSON.stringify([props.slug,props.questionId,props.roundId])} key={JSON.stringify([props.slug,props.questionId,props.roundId])} pending={props.pending} answered={props.answered}>{startOnOpen=><ActiveBankTutorPanel {...props} startOnOpen={startOnOpen}/>}</ExplicitTutorEntry>;
}
