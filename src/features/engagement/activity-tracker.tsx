'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useLocale} from 'next-intl';
import {useEffect,useRef} from 'react';
import {usePathname} from 'next/navigation';
import {activityPath,startActivityTracking} from './activity';
import {browserVisitSource} from './visit-source';
export function ActivityTracker(){
 const locale=useLocale();
 const pathname=usePathname(),tabId=useRef<string|null>(null),sequence=useRef(0);
 useEffect(()=>{
  let source=browserVisitSource();
  const path=activityPath(pathname);if(!path)return;
  tabId.current??=crypto.randomUUID();
  return startActivityTracking({tabId:tabId.current,path,window,document,nextSequence:()=>++sequence.current,send:async pulse=>{
   const headers:Record<string,string>={'content-type':'application/json','x-sushua-ui-locale':locale};
   if(source)headers['x-sushua-visit-source']=source;
   const response=await fetch('/api/v1/activity',{
    method:'POST',credentials:'same-origin',keepalive:true,headers,body:JSON.stringify(pulse),signal:AbortSignal.timeout(8000),
   });
   if(source&&response.status===200){try{if((await response.json())?.data?.sourceRecorded===true)source=null;}catch{/* Retry a missing acknowledgement on the next heartbeat. */}}
  }});
 },[pathname,locale]);
 return null;
}
