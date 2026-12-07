'use client';
import {useUiText} from '@/i18n/text';

import {useCallback,useEffect,useRef,useState,type RefObject} from 'react';
import {useEditor,type Editor} from '@tiptap/react';
import {noteClientExtensions} from './note-visual-view';
import {noteEditorContent} from './note-content';
import {beginChapterEdit,mergeChapterEdit,draftChapter,noteDraftKey,type ChapterEditSession,type NoteEditDraft} from './note-chapter-edit';
import {noteChapters} from './note-outline-model';
import {noteSchema} from './note-schema';
import {parsePresentation} from './note-presentation';
import {registerNoteEditGuard} from './note-edit-navigation';
import {courseRequest} from './client';
import {readNoteBackups,preserveNoteDraft,type NoteEditBackup,type NoteSaveState} from './note-edit-backups';
import type {NotePageNavigation} from './use-note-pages';
import type {CourseArtifact,CourseSource,NoteNode} from './model';
import type {NoteRange} from './note-optimization';

type Session={value:ChapterEditSession;selection:{from:number;to:number};anchorTop?:number};
export function useNoteEditing({courseId,learnerId,note,onSaved,onSource,readingView,navigation,wholeChapter=false}:{wholeChapter?:boolean;courseId:string;learnerId:string;note:CourseArtifact;onSaved:()=>void;onSource?: (source:CourseSource)=>void;readingView:boolean;navigation:RefObject<NotePageNavigation|null>}){
 const uiText=useUiText();
 const current=useRef(note),dirty=useRef(false),bodyGeneration=useRef(0),revision=useRef(0),mounted=useRef(true);
 const inFlight=useRef<Promise<CourseArtifact|undefined>|undefined>(undefined),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const sessionRef=useRef<Session|null>(null),chapterRef=useRef<Editor|null>(null),draftContent=useRef<NoteNode|null>(null);
 const restoreGeneration=useRef(0),writeGeneration=useRef(0),draftVersion=useRef(note.version);
 const syncOperation=useRef<Promise<CourseArtifact|undefined>|undefined>(undefined),latestOnline=useRef<CourseArtifact|undefined>(undefined);
 const syncAbort=useRef<AbortController|null>(null),syncRef=useRef<(next?:CourseArtifact)=>Promise<CourseArtifact|undefined>>(async()=>undefined);
 const composition=useRef(false),compositionWaiters=useRef<Array<()=>void>>([]);
 const [session,setSession]=useState<Session|null>(null),[chapterEditor,setChapterEditor]=useState<Editor|null>(null);
 const [saveState,setSaveState]=useState<NoteSaveState>('saved'),[notice,setNotice]=useState(''),[error,setError]=useState(''),[conflict,setConflict]=useState(false),[syncing,setSyncing]=useState(false),[finishing,setFinishing]=useState(false);
 const [backups,setBackups]=useState<NoteEditBackup[]>([]);
 const [selection,setSelection]=useState(''),[presentation,setPresentation]=useState(()=>parsePresentation(note.body.presentation));
 const [legacyDraft,setLegacyDraft]=useState<NoteEditDraft|null>(null);
 const selectionRange=useRef<NoteRange|undefined>(undefined),callbacks=useRef({onSaved,onSource});callbacks.current={onSaved,onSource};
 const key=noteDraftKey(typeof location==='undefined'?'':location.origin,learnerId,courseId,note.id);
 const conflictRef=useRef(false);
 const saveRef=useRef<(flush?:boolean)=>Promise<CourseArtifact|undefined>>(async()=>undefined);
 const reader=useEditor({extensions:noteClientExtensions(),immediatelyRender:false,editable:false,content:noteEditorContent(note.body),
  editorProps:{attributes:{'aria-label':uiText('课程笔记编辑器'),class:'v2-note-editor note-document'},handleClick:(_view,_pos,event)=>{
   const id=(event.target as HTMLElement).closest('[data-source-id]')?.getAttribute('data-source-id');
   const source=((current.current.body.sources??[]) as CourseSource[]).find(source=>source.id===id);if(!source)return false;callbacks.current.onSource?.(source);return true;
  }},
  onSelectionUpdate:({editor})=>{const {from,to}=editor.state.selection;selectionRange.current=from===to?undefined:{from,to};setSelection(editor.state.doc.textBetween(from,to,' ').slice(0,2000));},
 });
 const getContent=useCallback(()=>{
  const editing=sessionRef.current;
  if(editing)return mergeChapterEdit(editing.value,(chapterRef.current?.getJSON()??draftContent.current??editing.value.content) as NoteNode);
  return (reader?.getJSON()??noteEditorContent(current.current.body)) as NoteNode;
 },[reader]);
 const snapshotDraft=useCallback(():NoteEditDraft=>{
  const value=sessionRef.current,content=getContent();
  const to=value?value.value.from+noteSchema.nodeFromJSON((chapterRef.current?.getJSON()??draftContent.current??value.value.content) as NoteNode).content.size:undefined;
  return {content,version:draftVersion.current,presentation:current.current.body.presentation,...(value?{chapter:{from:value.value.from,to:to!,title:value.value.title}}:{})};
 },[getContent]);
 const persist=useCallback(()=>{
  try{localStorage.setItem(key,JSON.stringify(snapshotDraft()));return true;}
  catch{setError('本机空间不足，请先导出备份，暂时不要关闭页面。');return false;}
 },[snapshotDraft,key]);
 const schedule=useCallback(()=>{clearTimeout(timer.current);if(!composition.current&&!conflictRef.current)timer.current=setTimeout(()=>void saveRef.current(false),900);},[]);
 const markDirty=useCallback(()=>{revision.current++;dirty.current=true;persist();setSaveState('pending');schedule();},[persist,schedule]);
 const updateMetadata=useCallback((patch:Record<string,unknown>)=>{
  bodyGeneration.current++;current.current={...current.current,body:{...current.current.body,...patch}};
  if(patch.presentation)setPresentation(parsePresentation(patch.presentation));markDirty();
 },[markDirty]);
 const reveal=useCallback((position:number)=>{
  const generation=++restoreGeneration.current;
  requestAnimationFrame(()=>{
   if(!mounted.current||generation!==restoreGeneration.current||!reader||reader.isDestroyed)return;
   const target=Math.max(0,Math.min(position,reader.state.doc.content.size));navigation.current?.revealPosition(target);
   requestAnimationFrame(()=>{
    if(!mounted.current||!reader||reader.isDestroyed||generation!==restoreGeneration.current)return;
    const resolved=reader.state.doc.resolve(target),element=reader.view.nodeDOM(resolved.depth?resolved.before(1):0);
    if(element instanceof HTMLElement)element.scrollIntoView?.({block:'nearest',behavior:'instant'});
   });
  });
 },[navigation,reader]);
 const showReading=useCallback((content:NoteNode,position:number)=>{
  sessionRef.current=null;draftContent.current=null;chapterRef.current=null;setChapterEditor(null);setSession(null);setSelection('');selectionRange.current=undefined;
  reader?.commands.setContent(content,{emitUpdate:false});reveal(position);
 },[reader,reveal]);
 async function syncOnline(next?:CourseArtifact):Promise<CourseArtifact|undefined>{
  if(next&&(!latestOnline.current||next.version>latestOnline.current.version))latestOnline.current=next;
  if(syncOperation.current)return syncOperation.current;
  clearTimeout(timer.current);inFlight.current=undefined;const generation=++writeGeneration.current;
  conflictRef.current=true;setConflict(true);setSyncing(true);setError('');
  const abort=new AbortController();syncAbort.current=abort;
  const operation=(async()=>{
   try{
    let online=latestOnline.current;
    if(!online){
     const history=await courseRequest<Array<{version:number;title:string;body:Record<string,unknown>;createdAt:string}>>(courseId,`history?id=${note.id}`,undefined,undefined,learnerId||undefined,abort.signal);
     if(!history[0])throw Error('在线版本暂时无法读取，请重试。');online={...current.current,...history[0]};
    }
    if(composition.current)await new Promise<void>(resolve=>compositionWaiters.current.push(resolve));
    if(!mounted.current||generation!==writeGeneration.current)return undefined;
    if(latestOnline.current&&latestOnline.current.version>online.version)online=latestOnline.current;
    if(online.version<current.current.version||online.version<draftVersion.current)throw Error('在线版本尚未更新，请稍后重试。');
    const onlineContent=noteEditorContent(online.body);
    const active=sessionRef.current,chapter=navigation.current?.currentChapter(),position=active?active.value.from+(chapterRef.current?.state.selection.from??1):reader?.state.selection.from??0;
    const matchingChapter=noteChapters(noteSchema.nodeFromJSON(onlineContent)).find(item=>item.heading.title===(active?.value.title??chapter?.heading.title));
    const target=matchingChapter?Math.min(matchingChapter.to-1,matchingChapter.from+Math.max(1,position-(active?.value.from??chapter?.from??0))):position;
    if(dirty.current)setBackups(preserveNoteDraft(key,snapshotDraft(),current.current.body));
    // Backup and adoption are synchronous, so no keystroke can fall between them.
    localStorage.removeItem(key);dirty.current=false;current.current=online;draftVersion.current=online.version;
    setPresentation(parsePresentation(online.body.presentation));showReading(onlineContent,target);
    conflictRef.current=false;setConflict(false);setSaveState('saved');setNotice('已更新为在线版本');setError('');
    latestOnline.current=undefined;callbacks.current.onSaved();return online;
   }catch(cause){if(mounted.current&&generation===writeGeneration.current){setError(`${(cause as Error).message} 当前内容仍保留，请重试更新。`);setSaveState('failed');}return undefined;}
   finally{if(mounted.current&&generation===writeGeneration.current)setSyncing(false);}
  })();
  syncOperation.current=operation;
  const result=await operation;if(syncOperation.current===operation)syncOperation.current=undefined;return result;
 }
 syncRef.current=syncOnline;
 async function save(flush=true):Promise<CourseArtifact|undefined>{
  clearTimeout(timer.current);
  if(composition.current)await new Promise<void>(resolve=>compositionWaiters.current.push(resolve));
  if(!mounted.current||!reader)return undefined;
  if(conflictRef.current)return syncRef.current();
  if(inFlight.current){const result=await inFlight.current;if(!result)return undefined;return dirty.current?save(flush):current.current;}
  if(!dirty.current)return current.current;
  const content=getContent(),revisionAtStart=revision.current,metadataGeneration=bodyGeneration.current,generation=writeGeneration.current;
  const body={...current.current.body,content,contentFormat:'tiptap-markdown-v1'};
  setSaveState('saving');setError('');
  const operation=(async()=>{
   try{
    const saved=await courseRequest<CourseArtifact>(courseId,'artifacts',{id:note.id,version:current.current.version,kind:'note',title:note.title,body},undefined,learnerId||undefined);
    if(!mounted.current||generation!==writeGeneration.current)return undefined;
    const metadataChanged=bodyGeneration.current!==metadataGeneration;
    current.current=metadataChanged?{...saved,body:{...saved.body,presentation:current.current.body.presentation,notebookId:current.current.body.notebookId}}:saved;draftVersion.current=saved.version;
    if(revision.current===revisionAtStart){dirty.current=false;localStorage.removeItem(key);setSaveState('saved');}
    else{dirty.current=true;persist();setSaveState('pending');}
    callbacks.current.onSaved();return saved;
   }catch(cause){
    if(!mounted.current||generation!==writeGeneration.current)return undefined;
    if((cause as {code?:string}).code==='version_conflict')return syncRef.current();
    setError((cause as Error).message);setSaveState('failed');return undefined;
   }
  })();
  inFlight.current=operation;
  const result=await operation;if(inFlight.current===operation)inFlight.current=undefined;
  if(result&&dirty.current){if(flush)return save();schedule();}
  return result;
 }
 saveRef.current=save;
 const enter=useCallback((scope?:ReturnType<typeof noteChapters>[number])=>{
  if(!reader||sessionRef.current||conflictRef.current)return;
  restoreGeneration.current++;
  const doc=reader.state.doc,chapter=wholeChapter?null:scope??navigation.current?.currentChapter()??noteChapters(doc)[0]??null;
  const value=beginChapterEdit(doc.toJSON() as NoteNode,chapter);if(wholeChapter)value.title=note.title;
  const range=selectionRange.current;
  let from=range&&range.from>=value.from&&range.to<=value.to?range.from:chapter?.heading.position??value.from;
  if(!range){
   doc.forEach((node,pos)=>{if(pos<value.from||pos>=value.to||!node.isTextblock)return;const element=reader.view.nodeDOM(pos);if(element instanceof HTMLElement&&element.getBoundingClientRect().bottom>Math.max(100,parseFloat(getComputedStyle(window.document.documentElement).scrollPaddingTop)||0)&&element.getBoundingClientRect().top<window.innerHeight){if(from===(chapter?.heading.position??value.from))from=pos+1;}});
  }
  const local=Math.max(1,from-value.from),to=range&&range.from>=value.from&&range.to<=value.to?range.to-value.from:local;
  const element=reader.view.nodeDOM(Math.max(0,Math.min(from,doc.content.size-1)));
  const next={value,selection:{from:local,to},anchorTop:element instanceof HTMLElement?element.getBoundingClientRect().top:undefined};
  sessionRef.current=next;draftContent.current=value.content;setSession(next);setSelection('');selectionRange.current=undefined;
 },[reader,navigation,wholeChapter,note.title]);
 async function finish(){
  if(!sessionRef.current){const result=await save();return !!result&&!dirty.current&&!conflictRef.current;}setFinishing(true);
  try{
   const result=await save();if(!result||dirty.current||conflictRef.current)return false;
   const active=sessionRef.current;if(active)showReading(getContent(),active.value.from+(chapterRef.current?.state.selection.from??1));
   return true;
  }finally{if(mounted.current)setFinishing(false);}
 }
 const finishRef=useRef(finish);finishRef.current=finish;
 useEffect(()=>{if(!session&&!dirty.current&&!inFlight.current)return;return registerNoteEditGuard(()=>finishRef.current());},[session,saveState,conflict]);
 useEffect(()=>{mounted.current=true;const waiters=compositionWaiters.current;const leave=(event:BeforeUnloadEvent)=>{if(dirty.current||inFlight.current){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',leave);return()=>{mounted.current=false;syncAbort.current?.abort();clearTimeout(timer.current);waiters.splice(0).forEach(resolve=>resolve());window.removeEventListener('beforeunload',leave);};},[]);
 useEffect(()=>{
  if(!reader)return;
  try{setBackups(readNoteBackups(key));}catch{setError('本机备份暂时无法读取，原记录仍保留。');}
  try{
   const cached=JSON.parse(localStorage.getItem(key)??'null') as NoteEditDraft|null;
   if(cached?.content){
    const online=current.current;
    const document=noteSchema.nodeFromJSON(cached.content),content=document.toJSON() as NoteNode;reader.commands.setContent(content,{emitUpdate:false});
    if(cached.presentation){current.current={...current.current,body:{...current.current.body,presentation:cached.presentation}};setPresentation(parsePresentation(cached.presentation));}
    const value=beginChapterEdit(content,cached.chapter?draftChapter(content,cached.chapter):wholeChapter?null:noteChapters(document)[0]??null),next={value,selection:{from:1,to:1}};
    sessionRef.current=next;draftContent.current=value.content;setSession(next);dirty.current=true;draftVersion.current=cached.version;setSaveState('pending');
    if(cached.version!==current.current.version)void syncRef.current(cached.version<online.version?online:undefined);
    else{setNotice('已恢复本机草稿');schedule();}
   }else{const legacy=JSON.parse(localStorage.getItem(`sushua.note.v2:${courseId}:${note.id}`)??'null');if(legacy?.content)setLegacyDraft(legacy);}
  }catch{setError('本机草稿暂时无法读取，原记录仍保留。');}
 // Read once per identity and note. Successful autosave must never restore an old cache.
 },[reader,key,courseId,note.id,wholeChapter,schedule]);
 useEffect(()=>{
  if(!reader||note.version<=current.current.version)return;
  void syncRef.current(note);
 },[reader,note]);
 const autoEntered=useRef(false);
 useEffect(()=>{if(reader&&!readingView&&!autoEntered.current){autoEntered.current=true;enter();}},[reader,readingView,enter]);
 useEffect(()=>{if(!notice)return;const timeout=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timeout);},[notice]);
 return {
  reader,editor:session?chapterEditor:reader,session,editing:!!session,current,dirty,presentation,saveState,notice,error,setError,conflict,syncing,backups,finishing,selection,selectionRange,legacyDraft,setLegacyDraft,save,enter,finish,getContent,updateMetadata,
  onReady:(value:Editor|null)=>{chapterRef.current=value;setChapterEditor(value);},
  onChange:(content:NoteNode)=>{draftContent.current=content;markDirty();},
  onSelection:(from:number,to:number,text:string)=>{const offset=sessionRef.current?.value.from??0;selectionRange.current=from===to?undefined:{from:offset+from,to:offset+to};setSelection(text);},
  onComposition:(value:boolean)=>{composition.current=value;if(!value){compositionWaiters.current.splice(0).forEach(resolve=>resolve());if(dirty.current)schedule();}},
  cancelPositionRestore:()=>{restoreGeneration.current++;},
  mapReadPosition(position:number){
   const edit=sessionRef.current;if(!edit)return position;
   const size=noteSchema.nodeFromJSON((chapterRef.current?.getJSON()??draftContent.current??edit.value.content) as NoteNode).content.size;
   return position>=edit.value.to?position+size-(edit.value.to-edit.value.from):position>=edit.value.from?Math.min(position,edit.value.from+Math.max(0,size-1)):position;
  },
  async applyRemoteNote(next:CourseArtifact){if(next.version>current.current.version)await syncRef.current(next);},
  retrySync:()=>{latestOnline.current=undefined;return syncRef.current();},
  async stageContent(content:NoteNode,nextPresentation:unknown){if(!await finish())return false;reader?.commands.setContent(content,{emitUpdate:false});updateMetadata({presentation:parsePresentation(nextPresentation)});enter();return true;},
 };
}
