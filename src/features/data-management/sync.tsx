'use client';
import {useEffect,useState} from 'react';
import {dataRequest,type DataOverview} from './client';import {clearLearningCache} from './local-cache';
let working:Promise<void>|undefined;let lastCheck=0;
export function syncDataErasures(force=false):Promise<void>{
 if(working)return working;if(!force&&Date.now()-lastCheck<5000)return Promise.resolve();
 working=(async()=>{const data=await dataRequest<DataOverview>().catch(error=>{if(error.status===404)return null;throw error;});if(!data)return;
  const marker='sushua.data-cleared.v1:'+data.learnerId;const done=new Set<string>(JSON.parse(localStorage.getItem(marker)??'[]'));
  const deletions=data.items.filter(o=>o.kind==='delete');let changed=false;
  for(const op of deletions){if(done.has(op.id))continue;
   window.dispatchEvent(new CustomEvent('learning-data-erasing',{detail:{learnerId:data.learnerId,courseIds:op.courseIds,all:op.scope==='all'}}));
   await clearLearningCache({learnerId:data.learnerId,courseIds:op.courseIds,all:op.scope==='all',storage:localStorage,sessionStorage,indexedDB}).catch(()=>{throw Error('local_cache_cleanup_failed');});done.add(op.id);changed=true;
  }
  // Tombstones survive history pagination, so long-offline devices still clear old course drafts.
  await clearLearningCache({learnerId:data.learnerId,courseIds:data.erasedCourseIds,all:false,storage:localStorage,sessionStorage,indexedDB}).catch(()=>{throw Error('local_cache_cleanup_failed');});
  if(changed){localStorage.setItem(marker,JSON.stringify([...done]));window.dispatchEvent(new Event('study-library-changed'));const course=/^\/(?:courses|learn|practice|reviews|flashcards|wrong-questions|question-management)\/([^/]+)/.exec(window.location.pathname);if(course&&data.erasedCourseIds.includes(course[1]))window.location.assign('/courses');else if(deletions.some(op=>op.scope==='all'))window.location.reload();}
  lastCheck=Date.now();
 })().finally(()=>{working=undefined;});return working;
}
export function DataErasureSync(){const [error,setError]=useState('');useEffect(()=>{let stopped=false;const check=()=>{void syncDataErasures(true).then(()=>{if(!stopped)setError('');}).catch(e=>{if(!stopped&&e.message==='local_cache_cleanup_failed')setError('本机学习缓存清理未完成，请检查浏览器存储权限后刷新重试。');});};check();window.addEventListener('online',check);window.addEventListener('learning-data-changed',check);const visible=()=>{if(document.visibilityState==='visible')check();};document.addEventListener('visibilitychange',visible);const timer=setInterval(visible,15000);return()=>{stopped=true;clearInterval(timer);window.removeEventListener('online',check);window.removeEventListener('learning-data-changed',check);document.removeEventListener('visibilitychange',visible);};},[]);return error?<p role="alert">{error}</p>:null;}
