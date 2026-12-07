'use client';
import {useUiText} from '@/i18n/text';

import {flushSync} from 'react-dom';
import React,{createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {courseRequest} from './client';
import {hasNoteEditGuard,runNoteNavigation} from './note-edit-navigation';
import {noteDraftKey} from './note-chapter-edit';
import {ReadingNavigation,SourceReadingAnchorsContext} from './reading-navigation';
import {EnergyRecoveryLink} from '@/features/energy/client';
import type {ReadingDirectory} from './reading-chapter-model';
import type {CourseArtifact} from './model';

type ChapterScope={directory:ReadingDirectory;selected:string;select:(id:string)=>void;noteAligned:boolean};
const DocumentChaptersContext=createContext<ChapterScope|null>(null);
export const useDocumentChapters=()=>useContext(DocumentChaptersContext);
type Receipt={learnerId:string;directory?:ReadingDirectory;alignment?:{state:string;jobId?:string;errorCode?:string;resumeRequestId?:string;noteIds?:string[];notebookIds?:string[]}};
export function DocumentChapterScope({courseId,learnerId,version,active,note,onAligned,children}:{courseId:string;learnerId:string;version:string;active:boolean;note?:CourseArtifact;onAligned:()=>void;children:React.ReactNode}){
 const [receipt,setReceipt]=useState<Receipt>(),[selected,setSelected]=useState(''),[revision,setRevision]=useState(0),[adopting,setAdopting]=useState(false);
 const latest=useRef({note,onAligned});latest.current={note,onAligned};
 const noteWithoutDirectory=!!note&&!note.body.readingDirectoryId;
 const scope=`sushua.reading.chapter:${learnerId}:${courseId}:${version}`;
 useEffect(()=>{
  // Reading an existing note must not start a separate paid directory/alignment
  // operation or reorganize completed history. Reuse only its frozen directory.
  if(!version||!active||noteWithoutDirectory)return;
  const abort=new AbortController();let timer:ReturnType<typeof setTimeout>,applying=false;
  const schedule=(delay=1800)=>{timer=setTimeout(()=>void refresh(),delay);};
  async function refresh(){
   if(abort.signal.aborted)return;if(document.visibilityState==='hidden'){schedule(4000);return;}
   try{
    const value=await courseRequest<Receipt>(courseId,`reading/${version}/chapters`,{...(latest.current.note?{noteId:latest.current.note.id}:{})},undefined,learnerId,abort.signal);
    if(abort.signal.aborted||value.learnerId!==learnerId)return;setReceipt(value);
    if(value.directory?.state==='ready')setSelected(previous=>{
     const chapters=value.directory!.chapters;
     let saved='';try{const params=new URLSearchParams(location.search);saved=params.get('readingChapter')??localStorage.getItem(scope)??'';if(!saved&&latest.current.note){const root=latest.current.note,old=params.get('chapter')??localStorage.getItem(`sushua.note.chapter:${learnerId}:${courseId}:${root.id}`);const map=root.body.readingNodeMap as Array<{noteId:string;readingChapterId:string}>|undefined;saved=map?.find(n=>n.noteId===old)?.readingChapterId??'';}}catch{}
     return chapters.some(c=>c.id===previous)?previous:chapters.some(c=>c.id===saved)?saved:chapters[0]?.id??'';
    });
    const alignment=value.alignment;
    if(alignment?.state==='complete'&&alignment.jobId&&!applying){
     let draft=true;try{draft=(alignment.noteIds??[]).some(id=>!!localStorage.getItem(noteDraftKey(location.origin,learnerId,courseId,id)))||(alignment.notebookIds??[]).some(id=>JSON.parse(localStorage.getItem(`sushua.notebook:${learnerId}:${courseId}:${id}`)??'null')?.pending);}catch{}
     if(!hasNoteEditGuard()&&!draft){
      applying=true;flushSync(()=>setAdopting(true));try{await courseRequest(courseId,`reading/${version}/chapters`,{apply:alignment.jobId},undefined,learnerId,abort.signal);}finally{setAdopting(false);}
      if(!abort.signal.aborted){latest.current.onAligned();setRevision(n=>n+1);}return;
     }
    }
    if(!value.directory||value.directory.state==='pending'||['queued','running','waiting','complete'].includes(alignment?.state??''))schedule();
   }catch(error){if(!abort.signal.aborted){const code=(error as {code?:string}).code;if(['offline','request_timeout','course_quota_exceeded','sources_not_ready','course_unavailable'].includes(code??''))schedule(8000);}}
  }
  void refresh();const resume=()=>{clearTimeout(timer);void refresh();};window.addEventListener('sushua:energy-resumed',resume);
  return()=>{abort.abort();clearTimeout(timer);window.removeEventListener('sushua:energy-resumed',resume);};
 },[courseId,learnerId,version,active,note?.id,note?.version,noteWithoutDirectory,scope,revision]);
 useEffect(()=>{const restore=()=>{const id=new URLSearchParams(location.search).get('readingChapter');if(id)setSelected(id);};window.addEventListener('popstate',restore);return()=>window.removeEventListener('popstate',restore);},[]);
 const select=useCallback((id:string)=>{void runNoteNavigation(()=>{setSelected(id);try{localStorage.setItem(scope,id);}catch{}const url=new URL(location.href);url.searchParams.set('readingChapter',id);history.replaceState(null,'',url);window.scrollTo({top:0,behavior:'instant'});});},[scope]);
 const directory=receipt?.learnerId===learnerId&&receipt.directory?.documentVersionId===version&&(!note||note.body.readingDirectoryId===receipt.directory.id)?receipt.directory:undefined;
 const noteAligned=!!directory&&note?.body.readingDirectoryFingerprint===directory.fingerprint;
 const context=directory?.state==='ready'?{directory,selected,select,noteAligned}:null;
 return <DocumentChaptersContext.Provider value={context}><div className="reading-adoption-surface" inert={adopting||undefined}>{children}</div><ReadingPreparation receipt={receipt} retry={()=>setRevision(n=>n+1)} courseId={courseId} learnerId={learnerId}/></DocumentChaptersContext.Provider>;
}
function ReadingPreparation({receipt,retry,courseId,learnerId}:{receipt?:Receipt;retry:()=>void;courseId:string;learnerId:string}){
 const uiText = useUiText();

 const task=receipt?.directory?.state==='failed'?receipt.directory:receipt?.alignment?.state==='failed'?receipt.alignment:undefined;
 if(!task)return null;
 return <div className="reading-preparation" role="status"><span>{uiText("原有内容仍可阅读。")}</span>{task.errorCode?.startsWith('energy_')?<EnergyRecoveryLink code="energy_insufficient" compact requestId={task.resumeRequestId} work={task.jobId?{source:'course',id:task.jobId}:undefined}/>:task.errorCode==='teacher_generation_uncertain'?<span>{uiText("整理结果待确认")}</span>:<button onClick={()=>{if(task.jobId)void courseRequest(courseId,'jobs',{action:'retry',id:task.jobId},undefined,learnerId).then(retry);}}>{uiText("重新整理")}</button>}</div>;
}
export function DocumentReadingNavigation({original}:{original:boolean}){
 const scope=useDocumentChapters(),sourceAnchors=useContext(SourceReadingAnchorsContext);if(!scope||!original&&!scope.noteAligned)return null;
 return <ReadingNavigation items={scope.directory.chapters} selected={scope.selected} onSelect={scope.select} anchors={original?sourceAnchors?.items:undefined}/>;
}
