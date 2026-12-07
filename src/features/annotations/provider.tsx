'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {syncDataErasures} from '@/features/data-management/sync';
import React,{createContext,useContext,useEffect} from 'react';
import {createAnnotationSession} from './session';
import {annotationPersistence,pendingAnnotationScopes,moveAnnotationQueue} from './persistence';
import {useStudyLibrary} from '@/features/workspace/use-study-library';
import {scopeKey,type AnnotationScope} from './model';
import {syncNotebookDrafts} from '../courses/notebook-sync';
const Context=createContext({enabled:false,authEnabled:false});
const sessions=new Map<string,ReturnType<typeof createAnnotationSession>>();
function releaseIdleSessions(){for(const [key,session] of sessions){if(session.isIdle()){session.dispose();sessions.delete(key);}}}
export function annotationSession(learnerId:string,scope:AnnotationScope){
 const key=learnerId+':'+scopeKey(scope);let session=sessions.get(key);
 if(!session){let ownerKey:string|undefined;try{if(scope.kind==='bank')ownerKey=localStorage.getItem(`sushua:owner:${scope.bankSlug}`)??undefined;}catch{}
  session=createAnnotationSession({learnerId,scope,persistence:annotationPersistence,beforeSync:async()=>{await syncDataErasures();if(scope.kind==='notebook')await syncNotebookDrafts(learnerId,scope.workspaceId,scope.notebookId);},transport:(...args)=>fetch(...args),ownerKey});sessions.set(key,session);
 }
 return session;
}
export function AnnotationsProvider({enabled,authEnabled,notebookEnabled=false,children}:{enabled:boolean;authEnabled:boolean;notebookEnabled?:boolean;children:React.ReactNode}){
 const {learnerId}=useStudyLibrary(false);
 useEffect(()=>{const erase=(event:Event)=>{const d=(event as CustomEvent<{learnerId:string;courseIds:string[];all:boolean}>).detail;for(const [key,session] of sessions){if(key.startsWith(d.learnerId+':')&&(d.all||d.courseIds.some(id=>(key.startsWith(`${d.learnerId}:workspace:${id}:`)||key.startsWith(`${d.learnerId}:notebook:${id}:`))))){session.dispose();sessions.delete(key);}}};window.addEventListener('learning-data-erasing',erase);return()=>window.removeEventListener('learning-data-erasing',erase);},[]);
 useEffect(()=>{if((enabled||notebookEnabled)&&learnerId)void resumePendingAnnotations(learnerId);},[enabled,notebookEnabled,learnerId]);
 useEffect(()=>{if(!(enabled||notebookEnabled)||!learnerId)return;const sync=()=>{if(document.visibilityState!=='visible')return;releaseIdleSessions();void resumePendingAnnotations(learnerId);for(const [key,session] of sessions)if(key.startsWith(learnerId+':')&&session.snapshot().status!=='synced')void session.sync();};const visible=()=>{if(document.visibilityState==='visible')sync();};window.addEventListener('online',sync);document.addEventListener('visibilitychange',visible);const timer=setInterval(sync,15000);return()=>{clearInterval(timer);window.removeEventListener('online',sync);document.removeEventListener('visibilitychange',visible);};},[enabled,notebookEnabled,learnerId]);
 return <Context.Provider value={{enabled,authEnabled}}>{children}</Context.Provider>;
}
export const useAnnotations=()=>useContext(Context);
const resuming=new Set<string>();
export async function resumePendingAnnotations(learnerId:string){if(resuming.has(learnerId))return;resuming.add(learnerId);try{await syncDataErasures();await syncNotebookDrafts(learnerId).catch(()=>{});for(const scope of await pendingAnnotationScopes(learnerId)){if(document.visibilityState==='hidden')break;const session=annotationSession(learnerId,scope);await session.sync();if(session.snapshot().status==='identity-changed')break;}}catch{/* The active surface reports local storage failures. */}finally{resuming.delete(learnerId);releaseIdleSessions();}}
export async function acceptAnnotationClaim(result:{learner_id:string;from_learner_id?:string;workspace_id?:string|null;scopes?:string[]},bankScope?:AnnotationScope){
 if(!result.from_learner_id||result.from_learner_id===result.learner_id)return;
 const from=result.from_learner_id;
 if(result.workspace_id){const prefix=`sushua.notebook:${from}:${result.workspace_id}:`;const keys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).filter((k):k is string=>!!k&&k.startsWith(prefix));for(const key of keys){const value=localStorage.getItem(key);if(value!==null)localStorage.setItem(key.replace(`sushua.notebook:${from}:`,`sushua.notebook:${result.learner_id}:`),value);localStorage.removeItem(key);}}
 const pending=await pendingAnnotationScopes(from);
 for(const scope of pending){if(result.workspace_id?scope.kind!=='bank'&&scope.workspaceId===result.workspace_id:bankScope&&scopeKey(scope)===scopeKey(bankScope)){
  const old=from+':'+scopeKey(scope);sessions.get(old)?.dispose();sessions.delete(old);await moveAnnotationQueue(old,result.learner_id+':'+scopeKey(scope));
 }}
 await resumePendingAnnotations(result.learner_id);
}
