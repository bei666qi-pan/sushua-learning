'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {readCheckpoint,stageCheckpoint,flushCheckpoint} from './client';
import {targetKey,type LearningTarget,type LearningCursor,type ContinuityEntry} from './model';

export function useContinuity(learnerId:string|undefined,target:LearningTarget|undefined){
 const key=target?targetKey(target):'',scope=learnerId+':'+key;
 const [restored,setRestored]=useState<{scope:string;entry?:ContinuityEntry}>(),[error,setError]=useState('');
 const current=useRef({learnerId,target,scope});current.current={learnerId,target,scope};
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),touched=useRef('');
 useEffect(()=>{const {learnerId:actor,target:t}=current.current;if(!actor||!t)return;let alive=true;void readCheckpoint(actor,t).then(entry=>{if(alive&&touched.current!==scope)setRestored({scope,entry});}).catch(()=>{if(alive){setRestored({scope});setError('本机位置暂时无法保存，请保留此页。');}});return()=>{alive=false;};},[scope]); // target identity is its canonical key
 const flush=useCallback(()=>{const {learnerId,target}=current.current;if(!learnerId||!target)return;void flushCheckpoint(learnerId,target).then(()=>setError('')).catch(()=>setError('位置已在本机保存，联网后继续同步。'));},[]);
 useEffect(()=>{const departing=current.current;const hide=()=>{if(document.visibilityState==='hidden')flush();};window.addEventListener('online',flush);document.addEventListener('visibilitychange',hide);return()=>{clearTimeout(timer.current);if(departing.learnerId&&departing.target)void flushCheckpoint(departing.learnerId,departing.target).catch(()=>{});window.removeEventListener('online',flush);document.removeEventListener('visibilitychange',hide);};},[scope,flush]);
 const update=useCallback((cursor:LearningCursor,status:'active'|'complete'='active')=>{const {learnerId,target,scope}=current.current;if(!learnerId||!target)return;touched.current=scope;try{stageCheckpoint(learnerId,target,cursor,status);}catch{setError('位置暂未能保存，请保留此页后重试。');return;}clearTimeout(timer.current);timer.current=setTimeout(flush,600);},[flush]);
 return {restored:restored?.scope===scope?restored:undefined,update,error};
}
