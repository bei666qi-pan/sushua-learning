'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {courseRequest} from './client';
import {validNotebookCards,type Notebook,type NotebookCard} from './notebook-model';

export function useNotebook(workspaceId:string,learnerId:string,id:string) {
 const key=`sushua.notebook:${learnerId}:${workspaceId}:${id}`;
 const [value,setValue]=useState<Notebook>({id,version:0,cards:[]});
 const [status,setStatus]=useState('正在读取'),[error,setError]=useState(''),[ready,setReady]=useState(false);
 const current=useRef(value),loaded=useRef(false),dirty=useRef(false),generation=useRef(0),pending=useRef<Promise<void>|undefined>(undefined),blocked=useRef(false);
 const loading=useRef<Promise<void>>(Promise.resolve());
 const persist=useCallback((next:Notebook,isDirty:boolean)=>{localStorage.setItem(key,JSON.stringify({...next,pending:isDirty}));},[key]);
 const flush=useCallback(async():Promise<void>=>{
  if(!id||!learnerId)return;
  await loading.current;
  if(!loaded.current)throw Error('批注尚未读取完成，请稍后重试。');
  if(blocked.current)throw Error('笔记在其他页面更新，当前草稿已保留。请刷新后选择保留草稿或在线版本。');
  if(pending.current){await pending.current;if(dirty.current)return flush();return;}
  // An idle async function resolves synchronously. Do not store that resolved
  // promise as an active write, or a later edit will wait on itself forever.
  if(!dirty.current)return;
  const token=generation.current;
  pending.current=(async()=>{
   try{
    while(dirty.current&&generation.current===token){
     const snapshot=current.current;setStatus('正在同步');
     const saved=await courseRequest<Notebook>(workspaceId,'notebooks',snapshot,undefined,learnerId);
     if(generation.current!==token)return;
     const changed=JSON.stringify(current.current.cards)!==JSON.stringify(snapshot.cards);
     const next={...saved,cards:changed?current.current.cards:saved.cards};
     persist(next,changed);current.current=next;dirty.current=changed;setValue(next);
    }
    if(generation.current===token){setStatus('已同步');setError('');}
   }catch(cause){
    if(generation.current===token){setStatus('草稿保留在此设备');setError((cause as Error).message);if((cause as {code?:string}).code==='version_conflict'||(cause as {code?:string}).code==='learner_changed')blocked.current=true;}
    throw cause;
   }finally{pending.current=undefined;}
  })();await pending.current;
 },[id,learnerId,workspaceId,persist]);
 useEffect(()=>{
  let alive=true;const effectGeneration=++generation.current;loaded.current=false;blocked.current=false;dirty.current=false;setReady(false);setError('');
  current.current={id,version:0,cards:[]};setValue(current.current);
  if(!id||!learnerId)return;
  let local:Notebook&{pending?:boolean}|undefined;
  try{const data=JSON.parse(localStorage.getItem(key)??'null');if(data?.id===id&&validNotebookCards(data.cards)){local=data;current.current=data;setValue(data);dirty.current=!!data.pending;}}
  catch{setError('本地笔记无法读取，请检查浏览器存储。');}
  loading.current=courseRequest<Notebook>(workspaceId,`notebooks?id=${encodeURIComponent(id)}`,undefined,undefined,learnerId).then(remote=>{
   if(!alive)return;
   if(local?.pending){current.current=local;setValue(local);setStatus('已恢复本地草稿');}
   else{current.current=remote;setValue(remote);persist(remote,false);setStatus('已同步');}
  }).catch(cause=>{
   if(!alive)return;
   if((cause as {code?:string}).code==='not_found'&&(!local||local.version===0)){
    const next=local??{id,version:0,cards:[]};current.current=next;setValue(next);dirty.current=true;persist(next,true);setStatus('草稿保留在此设备');
   }else if(local){setStatus('已恢复本地草稿');setError((cause as Error).message);}
   else setError((cause as Error).message);
  }).finally(()=>{if(alive){loaded.current=true;setReady(true);}});
  return()=>{alive=false;generation.current=effectGeneration+1;loaded.current=false;};
 },[id,key,learnerId,workspaceId,persist]);
 useEffect(()=>{if(!ready)return;const run=()=>{void flush().catch(()=>{});};const timer=setTimeout(run,650);window.addEventListener('online',run);return()=>{clearTimeout(timer);window.removeEventListener('online',run);};},[ready,value,flush]);
 function update(cards:NotebookCard[]){
  if(!loaded.current||blocked.current)return;
  if(!validNotebookCards(cards)){setError('本节最多保存 200 张批注卡片。');return;}
  const next={...current.current,cards};
  try{persist(next,true);current.current=next;dirty.current=true;setValue(next);setStatus('已保存在此设备');setError('');}
  catch{setError('浏览器空间不足，批注尚未保存，请先导出备份。');}
 }
 async function reloadOnline(){
  const remote=await courseRequest<Notebook>(workspaceId,`notebooks?id=${encodeURIComponent(id)}`,undefined,undefined,learnerId);
  persist(remote,false);current.current=remote;dirty.current=false;blocked.current=false;setValue(remote);setError('');setStatus('已载入在线版本');
 }
 return {value,status,error,ready,update,flush,conflict:blocked.current,reloadOnline};
}
