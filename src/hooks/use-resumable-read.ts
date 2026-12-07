'use client';
import {useCallback,useEffect,useRef,useState} from 'react';

/** Read-only page data: one request, bounded waiting, and no background replay. */
export function useResumableRead<T>(read:((signal:AbortSignal)=>Promise<T>)|undefined,onValue:(value:T)=>void){
 const [loading,setLoading]=useState(Boolean(read)),[error,setError]=useState('');
 const valueRef=useRef(onValue),reloadRef=useRef<(force?:boolean)=>Promise<void>>(async()=>{});
 useEffect(()=>{valueRef.current=onValue;},[onValue]);
 const reload=useCallback(()=>reloadRef.current(true),[]);
 const refresh=useCallback(()=>reloadRef.current(false),[]);
 useEffect(()=>{
  let active=true,loaded=false,current:AbortController|undefined,pendingTimer:ReturnType<typeof setTimeout>|undefined,lastStarted=0,inFlight:Promise<void>|undefined,queuedRefresh:Promise<void>|undefined;
  setLoading(Boolean(read));setError('');
  function run(force=false):Promise<void>{
   if(!read||!active||document.visibilityState==='hidden')return Promise.resolve();
   if(current&&!current.signal.aborted){
    if(!force)return inFlight??Promise.resolve();
    queuedRefresh??=(inFlight??Promise.resolve()).then(()=>{queuedRefresh=undefined;return run(true);});
    return queuedRefresh;
   }
   if(!force&&Date.now()-lastStarted<1000)return Promise.resolve();
   lastStarted=Date.now();
   const request=new AbortController();current=request;
   const timer=setTimeout(()=>request.abort(new DOMException('Read timed out','TimeoutError')),15000);pendingTimer=timer;
   if(!loaded)setLoading(true);
   setError('');
   inFlight=(async()=>{try{
    const value=await read(request.signal);
    if(active&&current===request&&!request.signal.aborted){loaded=true;valueRef.current(value);}
   }catch(caught){
    if(active&&current===request&&(!request.signal.aborted||request.signal.reason?.name==='TimeoutError'))setError(request.signal.reason?.name==='TimeoutError'?'连接暂时没有响应，请重试。':caught instanceof Error&&!['AbortError','TypeError','SyntaxError'].includes(caught.name)?caught.message:'连接暂时不可用，请重试。');
   }finally{
    clearTimeout(timer);
    if(active&&current===request){current=undefined;pendingTimer=undefined;setLoading(false);}
   }})();
   return inFlight;
  }
  const refresh=()=>{void run();};
  const visible=()=>{
   if(document.visibilityState==='hidden')leave();
   else refresh();
  };
  const leave=()=>{current?.abort();current=undefined;clearTimeout(pendingTimer);pendingTimer=undefined;lastStarted=0;};
  reloadRef.current=run;
  void run(true);
  window.addEventListener('focus',refresh);window.addEventListener('pageshow',refresh);window.addEventListener('pagehide',leave);document.addEventListener('visibilitychange',visible);
  return()=>{active=false;leave();reloadRef.current=async()=>{};window.removeEventListener('focus',refresh);window.removeEventListener('pageshow',refresh);window.removeEventListener('pagehide',leave);document.removeEventListener('visibilitychange',visible);};
 },[read]);
 return {loading,error,reload,refresh};
}
