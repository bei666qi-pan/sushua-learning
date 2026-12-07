'use client';
import {useEffect} from 'react';
import {flushOperationalEvents,reportAiFallback,reportRuntimeError} from './client';
import {captureRuntimeDiagnostic} from './runtime-diagnostic';
export function OperationalReporter({runtimeDiagnosticUntil}:{runtimeDiagnosticUntil?:number}){
 useEffect(()=>{
  let last=0;const report=(event:ErrorEvent|PromiseRejectionEvent)=>{if(Date.now()-last<30000)return;last=Date.now();
   if(runtimeDiagnosticUntil&&Date.now()<runtimeDiagnosticUntil){
    try{void reportRuntimeError(captureRuntimeDiagnostic(event,window.location.origin,navigator.userAgent,window.location.pathname),runtimeDiagnosticUntil);return;}catch{/* Fall back to the existing generic event. */}
   }
   reportAiFallback('client_runtime_error','runtime_error');
  };
  const online=()=>void flushOperationalEvents();window.addEventListener('error',report);window.addEventListener('unhandledrejection',report);window.addEventListener('online',online);online();
  return()=>{window.removeEventListener('error',report);window.removeEventListener('unhandledrejection',report);window.removeEventListener('online',online);};
 },[runtimeDiagnosticUntil]);return null;
}
