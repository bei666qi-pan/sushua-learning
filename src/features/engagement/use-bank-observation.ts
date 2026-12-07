'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useEffect,useRef} from 'react';
import {createBankObservationBuffer} from './bank-observation';

export function useBankObservation(learnerId:string|undefined,enabled:boolean){
 const buffer=useRef<ReturnType<typeof createBankObservationBuffer>|null>(null);
 useEffect(()=>{
  if(!enabled||!learnerId)return;
  const current=createBankObservationBuffer({learnerId,sessionId:crypto.randomUUID(),send:async value=>{
   const response=await fetch('/api/v1/bank-activity',{method:'POST',credentials:'same-origin',keepalive:true,headers:{'content-type':'application/json'},body:JSON.stringify(value),signal:AbortSignal.timeout(8000)});
   if(!response.ok)throw Error('observation_unavailable');
  }});
  buffer.current=current;
  const visibility=()=>{if(document.visibilityState==='hidden')void current.flush();};
  const online=()=>{void current.flush();};
  document.addEventListener('visibilitychange',visibility);window.addEventListener('online',online);
  return()=>{buffer.current=null;document.removeEventListener('visibilitychange',visibility);window.removeEventListener('online',online);current.close();};
 },[learnerId,enabled]);
 return ()=>buffer.current?.answer();
}
