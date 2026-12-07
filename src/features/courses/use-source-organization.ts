'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useResumableRead} from '@/hooks/use-resumable-read';
import {ensureSiteAiConsent} from '@/features/ai/site-consent-browser';
import {courseRequest} from './client';

/** Shared read/recovery and explicit writes; source adapters keep their frozen ranges. */
export function useSourceOrganization<T extends {learnerId:string}>({courseId,learnerId,resource,isRunning,needsReconcile}:{courseId:string;learnerId:string;resource?:string;isRunning:(value:T)=>boolean;needsReconcile?:(value:T)=>boolean}){
 const identity=`${learnerId}:${courseId}:${resource??''}`,latest=useRef(identity),lock=useRef(''),terminal=useRef(false);
 latest.current=identity;
 const [snapshot,setSnapshot]=useState<{identity:string;value:T}>(),[submission,setSubmission]=useState(''),[failure,setFailure]=useState<{identity:string;message:string}>(),[choice,setChoice]=useState<{identity:string;original:boolean}>();
 useEffect(()=>{latest.current=identity;terminal.current=false;return()=>{latest.current='';};},[identity]);
 const read=useCallback(async(signal:AbortSignal)=>{
  try{
   let value=await courseRequest<T>(courseId,resource,undefined,undefined,learnerId,signal);
   if(value.learnerId!==learnerId)throw Error('学习身份已变化，请刷新页面。');
   if(needsReconcile?.(value)){
    await courseRequest(courseId,resource,{action:'reconcile'},undefined,learnerId,signal);
    value=await courseRequest<T>(courseId,resource,undefined,undefined,learnerId,signal);
    if(value.learnerId!==learnerId)throw Error('学习身份已变化，请刷新页面。');
   }
   terminal.current=false;return value;
  }catch(error){if(latest.current===identity)terminal.current=[401,403,404,409,422].includes((error as {status?:number}).status??0);throw error;}
 },[courseId,learnerId,resource,needsReconcile,identity]);
 const {loading,error,reload,refresh}=useResumableRead(resource?read:undefined,value=>setSnapshot({identity,value}));
 const value=snapshot?.identity===identity?snapshot.value:undefined,running=!!value&&isRunning(value),busy=submission===identity;
 useEffect(()=>{
  if(!running)return;let stopped=false,timer:ReturnType<typeof setTimeout>;
  async function poll(){await refresh();if(!stopped&&!terminal.current)timer=setTimeout(()=>void poll(),2500);}
  timer=setTimeout(()=>void poll(),2500);return()=>{stopped=true;clearTimeout(timer);};
 },[running,refresh,identity]);
 async function create(storage:string,input:Record<string,unknown>={}){
  if(!resource||lock.current===identity)return false;const started=identity;lock.current=started;setSubmission(started);setFailure(undefined);
  try{
   if(await ensureSiteAiConsent()!==learnerId)throw Error('学习身份已变化，请刷新页面。');if(latest.current!==started)return false;
   let key:string;try{key=localStorage.getItem(storage)??crypto.randomUUID();localStorage.setItem(storage,key);}catch{throw Error('无法保存任务进度，请检查浏览器存储后重试。');}
   await courseRequest(courseId,resource,{action:'create',...input},key,learnerId);
   try{localStorage.removeItem(storage);}catch{/* A confirmed request can safely retain its idempotency key. */}
   if(latest.current!==started)return false;
   setChoice({identity,original:false});await reload();return true;
  }catch(error){if(latest.current===started)setFailure({identity,message:(error as Error).message});return false;}
  finally{if(lock.current===started)lock.current='';if(latest.current===started)setSubmission('');}
 }
 return {value,loading,error,reload,running,busy,create,actionError:failure?.identity===identity?failure.message:'',original:choice?.identity===identity&&choice.original,onOriginalChange:(original:boolean)=>setChoice({identity,original})};
}
