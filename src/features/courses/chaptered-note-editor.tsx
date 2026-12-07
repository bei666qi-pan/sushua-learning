'use client';
import {useUiText} from '@/i18n/text';

import React,{useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {LoadingState} from '@/components/ui/loading-state';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {ActionMenuItem} from '@/components/ui/action-menu';
import {NoteDocument} from './note-document';
import {createSharedPreparationPoller} from '@/features/learning/shared-preparation-poller';
import {EnergyRecoveryLink} from '@/features/energy/client';
import {Select,SelectContent,SelectGroup,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {ReadingControls,ReadingNavigation} from './reading-navigation';
import {useDocumentChapters} from './document-chapter-scope';
import {courseRequest} from './client';
import type {CourseArtifact,CourseSource,NoteNode} from './model';
import type {NoteChapter,NoteBookGeneration} from './chaptered-notes-store';
import type {Notebook,NotebookCard} from './notebook-model';
import type {AnnotationDocument} from '@/features/annotations/model';

export type NoteExportCollection={title:string;content:NoteNode;sources:CourseSource[];cards?:NotebookCard[];ink?:Record<string,AnnotationDocument>};
type Manifest={learnerId:string;note?:{version:number};chapters:NoteChapter[];nextCursor?:number;generation?:NoteBookGeneration};
export async function readChapterDirectory(courseId:string,root:string,learnerId:string,signal?:AbortSignal,onGeneration?:(generation:NoteBookGeneration|undefined,version?:number)=>void){
 const chapters:NoteChapter[]=[];let cursor=-1;
 for(;;){const page=await courseRequest<Manifest>(courseId,`notes/${root}/chapters?cursor=${cursor}`,undefined,undefined,learnerId,signal);if(page.learnerId!==learnerId)throw Error('learner_changed');if(cursor===-1&&!signal?.aborted)onGeneration?.(page.generation,page.note?.version);chapters.push(...page.chapters);if(page.nextCursor===undefined)return chapters;if(page.nextCursor<=cursor)throw Error('invalid_chapter_cursor');cursor=page.nextCursor;}
}
export function ChapteredNoteEditor({courseId,learnerId,root,notebookEnabled=false,children}:{courseId:string;learnerId:string;root:CourseArtifact;notebookEnabled?:boolean;children:(chapter:CourseArtifact,exportCollection:()=>Promise<NoteExportCollection>,beforeLeave:React.RefObject<(()=>Promise<boolean>)|null>,legacyAction:React.ReactNode)=>React.ReactNode}){
 const uiText = useUiText();

 const shared=useDocumentChapters();
 const [chapters,setChapters]=useState<NoteChapter[]>([]),[selected,setSelected]=useState(''),[note,setNote]=useState<CourseArtifact>(),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const beforeLeave=useRef<(()=>Promise<boolean>)|null>(null),changing=useRef(false);
 const [loadedScope,setLoadedScope]=useState('');
 const [legacyOpen,setLegacyOpen]=useState(false),[legacy,setLegacy]=useState<{scope:string;body:Record<string,unknown>}>();
 const [generation,setGeneration]=useState<NoteBookGeneration>();
 const [generationScope,setGenerationScope]=useState(''),[directoryScope,setDirectoryScope]=useState(''),[childRetry,setChildRetry]=useState(0),[chapterRevision,setChapterRevision]=useState(root.version);
 const directoryRefresh=useRef<()=>void>(()=>{}),lastRootVersion=useRef(root.version);
 const scope=`sushua.note.chapter:${learnerId}:${courseId}:${root.id}`;
 useEffect(()=>{
  setError('');
  const poller=createSharedPreparationPoller(async signal=>{
   let progress:NoteBookGeneration|undefined,revision:number|undefined;
   const items=await readChapterDirectory(courseId,root.id,learnerId,signal,(value,version)=>{progress=value;revision=version;});
   return {state:progress&&['queued','running'].includes(progress.state)?'running':'complete',items,progress,revision};
  },{visible:()=>document.visibilityState==='visible'});
  directoryRefresh.current=poller.refresh;
  const unsubscribe=poller.subscribe(({items,progress,revision})=>{
   setError('');setGeneration(progress);setGenerationScope(scope);setDirectoryScope(scope);setChapters(items);if(revision)setChapterRevision(revision);
   setSelected(current=>items.some(c=>c.id===current)?current:items.some(c=>c.id===new URLSearchParams(location.search).get('chapter'))?new URLSearchParams(location.search).get('chapter')!:items.some(c=>c.id===localStorage.getItem(scope))?localStorage.getItem(scope)!:items[0]?.id??'');
   if(!items.length)setLoading(false);
  },error=>{setError((error as Error).message);setLoading(false);});
  const visible=()=>{if(document.visibilityState==='visible')poller.refresh();};
  window.addEventListener('sushua:energy-resumed',poller.refresh);document.addEventListener('visibilitychange',visible);
  return()=>{unsubscribe();directoryRefresh.current=()=>{};window.removeEventListener('sushua:energy-resumed',poller.refresh);document.removeEventListener('visibilitychange',visible);};
 },[courseId,root.id,learnerId,scope]);
 useEffect(()=>{if(lastRootVersion.current!==root.version){lastRootVersion.current=root.version;directoryRefresh.current();}},[root.version]);
 useEffect(()=>{if(!selected)return;const abort=new AbortController();setLoading(true);setError('');void courseRequest<{learnerId:string;note:CourseArtifact}>(courseId,`notes/${root.id}/chapters/${selected}`,undefined,undefined,learnerId,abort.signal).then(value=>{if(abort.signal.aborted)return;if(value.learnerId!==learnerId)throw Error('learner_changed');setNote(value.note);setLoadedScope(scope);setLoading(false);}).catch(e=>{if(!abort.signal.aborted){setError((e as Error).message);setLoading(false);}});return()=>abort.abort();},[courseId,root.id,root.version,selected,learnerId,scope,chapterRevision,childRetry]);
 const sharedParts=shared?.noteAligned?chapters.filter(c=>c.readingChapterId===shared.selected):[];
 const sharedSelected=sharedParts.find(c=>c.id===selected)?.id??sharedParts[0]?.id;
 useEffect(()=>{if(shared?.noteAligned)setSelected(sharedSelected??'');},[shared?.noteAligned,sharedSelected]);
 async function select(id:string){if(changing.current||id===selected)return;changing.current=true;try{if(beforeLeave.current&&!await beforeLeave.current())return;localStorage.setItem(scope,id);const url=new URL(location.href);url.searchParams.set('chapter',id);history.replaceState(null,'',url);setSelected(id);}finally{changing.current=false;}}
 async function exportCollection(){
  if(beforeLeave.current&&!await beforeLeave.current())throw Error('请先保存当前章节。');
  const directory=await readChapterDirectory(courseId,root.id,learnerId),content:NoteNode[]=[];const sources=new Map<string,CourseSource>();
  const notebooks=new Set<string>(),cards:NotebookCard[]=[],ink:Record<string,AnnotationDocument>={};
  for(const chapter of directory){const value=await courseRequest<{learnerId:string;note:CourseArtifact}>(courseId,`notes/${root.id}/chapters/${chapter.id}`,undefined,undefined,learnerId);if(value.learnerId!==learnerId)throw Error('learner_changed');content.push(...((value.note.body.content as NoteNode)?.content??[]));for(const source of (value.note.body.sources??[]) as CourseSource[]){const old=sources.get(source.id);sources.set(source.id,old&&!old.text.includes(source.text)?{...old,text:old.text+'\n'+source.text}:old??source);}
   for(const id of [value.note.body.notebookId,...(value.note.body.readingAdditionalNotebookIds as string[]??[])]){
   if(notebookEnabled&&typeof id==='string'&&!notebooks.has(id)){notebooks.add(id);const notebook=await courseRequest<Notebook>(courseId,`notebooks?id=${id}`,undefined,undefined,learnerId);cards.push(...notebook.cards);Object.assign(ink,await (await import('./notebook-export-client')).readNotebookInk(courseId,learnerId,notebook));}}
  }
  const labels=new Map([...sources.keys()].map((id,i)=>[id,String(i+1)]));
  const renumber=(node:NoteNode):NoteNode=>({...node,...(node.type==='sourceCitation'?{attrs:{...node.attrs,label:labels.get(String(node.attrs?.id))??node.attrs?.label}}:{}),...(node.content?{content:node.content.map(renumber)}:{})});
  return {title:root.title,content:{type:'doc',content:content.map(renumber)},sources:[...sources.values()],...(notebookEnabled?{cards,ink}:{})};
 }
 async function openLegacy(){setLegacyOpen(true);setError('');try{const retained=root.body.readingLegacyNotes as Array<{id:string;version:number}>|undefined;if(retained?.length){const versions=await Promise.all(retained.map(item=>courseRequest<Array<{body:Record<string,unknown>}>>(courseId,`history?id=${item.id}&version=${item.version}`,undefined,undefined,learnerId)));const bodies=versions.flatMap(rows=>rows[0]?[rows[0].body]:[]).filter(body=>body.noteLayout!=='chapters-v1');setLegacy({scope,body:{content:{type:'doc',content:bodies.flatMap(body=>(body.content as NoteNode)?.content??[])},sources:bodies.flatMap(body=>(body.sources??[]) as CourseSource[])}});}else{const versions=await courseRequest<Array<{body:Record<string,unknown>}>>(courseId,`history?id=${root.id}&version=${root.body.legacyVersion}`,undefined,undefined,learnerId);if(versions[0])setLegacy({scope,body:versions[0].body});}}catch(e){setError((e as Error).message);}}
 const visibleChapters=directoryScope===scope?chapters:[];

 return <div className="course-chaptered-note">
  {generationScope===scope&&generation?.state==='failed'&&generation.errorCode?.startsWith('energy_')&&<div className="course-note-energy-notice" role="status"><span>{uiText("体力不足，已有内容可读。")}</span><EnergyRecoveryLink code="energy_insufficient" compact requestId={generation.resumeRequestId} work={generation.resumeWork}/></div>}
  {shared?.noteAligned&&sharedParts.length>1&&<ReadingControls><Select value={selected} onValueChange={id=>void select(id)}><SelectTrigger className="reading-part-trigger" aria-label={uiText("本章内容部分")}><SelectValue>{uiText("部分")}{Math.max(0,sharedParts.findIndex(c=>c.id===selected))+1}/{sharedParts.length}</SelectValue></SelectTrigger><SelectContent><SelectGroup>{sharedParts.map((part,i)=><SelectItem key={part.id} value={part.id}>{uiText("第")}{i+1} {uiText("部分")}</SelectItem>)}</SelectGroup></SelectContent></Select></ReadingControls>}
  {!shared?.noteAligned&&<ReadingControls><ReadingNavigation items={visibleChapters} selected={selected} onSelect={id=>void select(id)} busy={loading}/></ReadingControls>}
  {error&&<div role="status"><p>{uiText.error(error)}</p><Button variant="ghost" onClick={()=>{directoryRefresh.current();setChildRetry(n=>n+1);}}>{uiText("重新读取")}</Button></div>}
  {shared?.noteAligned&&!sharedSelected?(directoryScope!==scope||chapterRevision<root.version?<LoadingState label={uiText("正在读取章节…")}/>:<p className="course-study-empty">{uiText("本章暂无笔记。")}</p>):loading&&(!note||note.id!==selected)?<LoadingState label={uiText("正在读取章节…")}/>:note&&note.id===selected&&(!shared?.noteAligned||note.body.readingChapterId===shared.selected)&&loadedScope===scope?children(note,exportCollection,beforeLeave,root.body.legacyVersion?<ActionMenuItem onSelect={()=>void openLegacy()}>{uiText("整理前版本")}</ActionMenuItem>:null):!error&&<p role="status">{uiText("正在整理第一章…")}</p>}
  <Dialog open={legacyOpen} onOpenChange={setLegacyOpen}><DialogContent className="nb-preview-dialog"><DialogTitle>{uiText("整理前版本")}</DialogTitle><DialogDescription className="sr-only">{uiText("分章前保存的完整笔记。")}</DialogDescription>{legacy?.scope===scope?<NoteDocument content={legacy.body.content as NoteNode} sources={(legacy.body.sources??[]) as CourseSource[]}/>:<LoadingState label={uiText("正在读取历史…")}/>}</DialogContent></Dialog>
 </div>;
}
